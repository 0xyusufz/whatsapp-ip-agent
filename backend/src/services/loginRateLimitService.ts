import { randomUUID } from 'node:crypto';
import { createClient } from 'redis';
import { env } from '../config/env';

const RATE_LIMIT_ATTEMPT_LIMIT = 5;
const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
const DEGRADED_LOG_INTERVAL_MS = 60 * 1000;

const RATE_LIMIT_ADMISSION_SCRIPT = `
  -- login-rate-limit-admit
  local key = KEYS[1]
  local now = tonumber(ARGV[1])
  local windowMs = tonumber(ARGV[2])
  local limit = tonumber(ARGV[3])
  local attemptId = ARGV[4]
  local pendingId = 'pending:' .. attemptId

  redis.call('ZREMRANGEBYSCORE', key, '-inf', now - windowMs)
  local count = redis.call('ZCARD', key)
  if count >= limit then
    return 0
  end
  redis.call('ZADD', key, now, pendingId)
  redis.call('PEXPIRE', key, windowMs)
  return attemptId
`;

const RATE_LIMIT_FINALIZE_SCRIPT = `
  -- login-rate-limit-finalize
  local key = KEYS[1]
  local now = tonumber(ARGV[1])
  local windowMs = tonumber(ARGV[2])
  local attemptId = ARGV[3]
  local succeeded = ARGV[4] == '1'
  local pendingId = 'pending:' .. attemptId
  local failedId = 'failed:' .. attemptId

  local score = redis.call('ZSCORE', key, pendingId)
  if not score then
    return 0
  end
  score = tonumber(score)
  if score <= now - windowMs then
    redis.call('ZREM', key, pendingId)
    if redis.call('ZCARD', key) == 0 then
      redis.call('DEL', key)
    end
    return 0
  end

  redis.call('ZREM', key, pendingId)
  if succeeded then
    local members = redis.call('ZRANGE', key, 0, -1)
    for _, member in ipairs(members) do
      if string.sub(member, 1, 7) == 'failed:' then
        redis.call('ZREM', key, member)
      end
    end
  else
    redis.call('ZADD', key, score, failedId)
  end
  if redis.call('ZCARD', key) == 0 then
    redis.call('DEL', key)
  end
  return 1
`;

export interface LoginRateLimitStore {
  admitAttempt: (key: string) => Promise<string | null>;
  finalizeAttempt: (key: string, reservationId: string, succeeded: boolean) => Promise<void>;
}

export interface LoginRateLimitRedisClient {
  on(event: 'error', listener: (error: Error) => void): void;
  connect(): Promise<unknown>;
  eval(script: string, options: { keys: string[]; arguments: string[] }): Promise<unknown>;
}

export interface LoginRateLimitServiceOptions {
  createRedisClient?: () => LoginRateLimitRedisClient;
  memoryFallback?: boolean;
  now?: () => number;
}

export class LoginRateLimitUnavailableError extends Error {
  constructor() {
    super('Login rate limiting is unavailable');
    this.name = 'LoginRateLimitUnavailableError';
  }
}

class MemoryLoginRateLimitStore implements LoginRateLimitStore {
  private readonly map = new Map<string, Map<string, { timestamp: number; failed: boolean }>>();

  constructor(private readonly now: () => number) {}

  private prune(key: string): Map<string, { timestamp: number; failed: boolean }> {
    const cutoff = this.now() - RATE_LIMIT_WINDOW_MS;
    const attempts = this.map.get(key) ?? new Map<string, { timestamp: number; failed: boolean }>();
    for (const [reservationId, attempt] of attempts) {
      if (attempt.timestamp <= cutoff) attempts.delete(reservationId);
    }
    this.map.set(key, attempts);
    return attempts;
  }

  async admitAttempt(key: string): Promise<string | null> {
    const attempts = this.prune(key);
    if (attempts.size >= RATE_LIMIT_ATTEMPT_LIMIT) return null;
    const reservationId = randomUUID();
    attempts.set(reservationId, { timestamp: this.now(), failed: false });
    return reservationId;
  }

  async finalizeAttempt(key: string, reservationId: string, succeeded: boolean): Promise<void> {
    const attempts = this.map.get(key);
    const attempt = attempts?.get(reservationId);
    if (!attempt || attempt.failed) return;
    if (attempt.timestamp <= this.now() - RATE_LIMIT_WINDOW_MS) {
      attempts?.delete(reservationId);
    } else if (succeeded) {
      for (const [id, existingAttempt] of attempts ?? []) {
        if (existingAttempt.failed) attempts?.delete(id);
      }
      attempts?.delete(reservationId);
    } else {
      attempt.failed = true;
    }
    if (attempts?.size === 0) this.map.delete(key);
  }
}

export class LoginRateLimitService implements LoginRateLimitStore {
  private client: LoginRateLimitRedisClient | null = null;
  private initPromise: Promise<LoginRateLimitRedisClient> | null = null;
  private readonly memoryStore: MemoryLoginRateLimitStore;
  private readonly now: () => number;
  private lastDegradedLogAt: number | undefined;

  constructor(private readonly options: LoginRateLimitServiceOptions = {}) {
    this.now = options.now ?? Date.now;
    this.memoryStore = new MemoryLoginRateLimitStore(this.now);
  }

  private logDegraded(context: string, error: unknown): void {
    const now = this.now();
    if (
      this.lastDegradedLogAt !== undefined &&
      now - this.lastDegradedLogAt < DEGRADED_LOG_INTERVAL_MS
    ) {
      return;
    }
    this.lastDegradedLogAt = now;
    console.warn(
      `[login-rate-limit] ${context}: ${error instanceof Error ? error.message : String(error)}; login requests fail closed.`
    );
  }

  private async lazyConnect(): Promise<LoginRateLimitRedisClient> {
    if (this.client) return this.client;
    if (this.initPromise) return this.initPromise;
    const createRedisClient = this.options.createRedisClient;
    if (!createRedisClient) {
      throw new LoginRateLimitUnavailableError();
    }

    this.initPromise = (async () => {
      const client = createRedisClient();
      client.on('error', (error) => {
        this.logDegraded('Redis login rate-limit error', error);
      });
      await client.connect();
      this.client = client;
      return client;
    })().catch((error) => {
      this.initPromise = null;
      throw error;
    });

    return this.initPromise;
  }

  private async withRedis<T>(
    action: (client: LoginRateLimitRedisClient) => Promise<T>
  ): Promise<T> {
    try {
      const client = await this.lazyConnect();
      return await action(client);
    } catch (error) {
      this.logDegraded('Redis login rate-limit operation failed', error);
      throw new LoginRateLimitUnavailableError();
    }
  }

  async admitAttempt(key: string): Promise<string | null> {
    if (this.options.memoryFallback) {
      return this.memoryStore.admitAttempt(key);
    }

    return this.withRedis(async (client) => {
      const reservationId = randomUUID();
      const result = await client.eval(
        RATE_LIMIT_ADMISSION_SCRIPT,
        {
          keys: [key],
          arguments: [
            String(this.now()),
            String(RATE_LIMIT_WINDOW_MS),
            String(RATE_LIMIT_ATTEMPT_LIMIT),
            reservationId
          ]
        }
      );
      return typeof result === 'string' ? result : null;
    });
  }

  async finalizeAttempt(key: string, reservationId: string, succeeded: boolean): Promise<void> {
    if (this.options.memoryFallback) {
      return this.memoryStore.finalizeAttempt(key, reservationId, succeeded);
    }

    await this.withRedis(async (client) => {
      await client.eval(
        RATE_LIMIT_FINALIZE_SCRIPT,
        {
          keys: [key],
          arguments: [
            String(this.now()),
            String(RATE_LIMIT_WINDOW_MS),
            reservationId,
            succeeded ? '1' : '0'
          ]
        }
      );
      return undefined;
    });
  }
}

const productionRedisClientFactory = env.APP_REDIS_URL
  ? (): LoginRateLimitRedisClient => {
    const client = createClient({ url: env.APP_REDIS_URL });
    return {
      on: (event, listener) => {
        client.on(event, listener);
      },
      connect: () => client.connect(),
      eval: (script, options) => client.eval(script, options)
    };
  }
  : undefined;

export const loginRateLimitService: LoginRateLimitStore = new LoginRateLimitService({
  createRedisClient: productionRedisClientFactory,
  memoryFallback: process.env.NODE_ENV === 'test' && !env.APP_REDIS_URL
});

export const LOGIN_ATTEMPT_LIMIT = RATE_LIMIT_ATTEMPT_LIMIT;
export const LOGIN_ATTEMPT_WINDOW_MS = RATE_LIMIT_WINDOW_MS;
