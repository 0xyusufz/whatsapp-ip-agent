import { createClient } from 'redis';
import { env } from '../config/env';

const RATE_LIMIT_ATTEMPT_LIMIT = 5;
const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
const DEGRADED_LOG_INTERVAL_MS = 60 * 1000;

const RATE_LIMIT_CHECK_SCRIPT = `
  local key = KEYS[1]
  local now = tonumber(ARGV[1])
  local windowMs = tonumber(ARGV[2])
  local limit = tonumber(ARGV[3])

  redis.call('ZREMRANGEBYSCORE', key, '-inf', now - windowMs)
  local count = redis.call('ZCARD', key)
  if count >= limit then
    return 1
  end
  return 0
`;

const RATE_LIMIT_RECORD_FAILURE_SCRIPT = `
  local key = KEYS[1]
  local now = tonumber(ARGV[1])
  local windowMs = tonumber(ARGV[2])
  local member = tostring(now) .. ':' .. tostring(math.random(0, 999999999))

  redis.call('ZREMRANGEBYSCORE', key, '-inf', now - windowMs)
  redis.call('ZADD', key, now, member)
  redis.call('PEXPIRE', key, windowMs)
  return redis.call('ZCARD', key)
`;

export interface LoginRateLimitStore {
  isBlocked: (key: string) => Promise<boolean>;
  recordFailure: (key: string) => Promise<void>;
  clear: (key: string) => Promise<void>;
}

export interface LoginRateLimitRedisClient {
  on(event: 'error', listener: (error: Error) => void): void;
  connect(): Promise<unknown>;
  eval(script: string, options: { keys: string[]; arguments: string[] }): Promise<unknown>;
  del(key: string): Promise<number>;
}

export interface LoginRateLimitServiceOptions {
  createRedisClient?: () => LoginRateLimitRedisClient;
  memoryFallback?: boolean;
  now?: () => number;
}

class MemoryLoginRateLimitStore implements LoginRateLimitStore {
  private readonly map = new Map<string, number[]>();

  constructor(private readonly now: () => number) {}

  private prune(key: string): number[] {
    const cutoff = this.now() - RATE_LIMIT_WINDOW_MS;
    const attempts = (this.map.get(key) ?? []).filter((timestamp) => timestamp > cutoff);
    this.map.set(key, attempts);
    return attempts;
  }

  async isBlocked(key: string): Promise<boolean> {
    const attempts = this.prune(key);
    return attempts.length >= RATE_LIMIT_ATTEMPT_LIMIT;
  }

  async recordFailure(key: string): Promise<void> {
    const attempts = this.prune(key);
    attempts.push(this.now());
    this.map.set(key, attempts);
  }

  async clear(key: string): Promise<void> {
    this.map.delete(key);
  }
}

export class LoginRateLimitService implements LoginRateLimitStore {
  private client: LoginRateLimitRedisClient | null = null;
  private initPromise: Promise<LoginRateLimitRedisClient | null> | null = null;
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
      `[login-rate-limit] ${context}: ${error instanceof Error ? error.message : String(error)}; fail-open enabled.`
    );
  }

  private async lazyConnect(): Promise<LoginRateLimitRedisClient | null> {
    if (this.client) return this.client;
    if (this.initPromise) return this.initPromise;
    const createRedisClient = this.options.createRedisClient;
    if (!createRedisClient) {
      return null;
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
      this.logDegraded('Redis login rate-limit unavailable', error);
      this.initPromise = null;
      return null;
    });

    return this.initPromise;
  }

  private async withRedis<T>(
    action: (client: LoginRateLimitRedisClient) => Promise<T>,
    fallback: T
  ): Promise<T> {
    try {
      const client = await this.lazyConnect();
      if (!client) {
        return fallback;
      }
      return await action(client);
    } catch (error) {
      this.logDegraded('Redis login rate-limit operation failed', error);
      return fallback;
    }
  }

  async isBlocked(key: string): Promise<boolean> {
    if (this.options.memoryFallback) {
      return this.memoryStore.isBlocked(key);
    }

    const blocked = await this.withRedis(async (client) => {
      const result = await client.eval(
        RATE_LIMIT_CHECK_SCRIPT,
        {
          keys: [key],
          arguments: [String(this.now()), String(RATE_LIMIT_WINDOW_MS), String(RATE_LIMIT_ATTEMPT_LIMIT)]
        }
      );
      return Number(result) === 1;
    }, false);

    return blocked;
  }

  async recordFailure(key: string): Promise<void> {
    if (this.options.memoryFallback) {
      await this.memoryStore.recordFailure(key);
      return;
    }

    await this.withRedis(async (client) => {
      await client.eval(
        RATE_LIMIT_RECORD_FAILURE_SCRIPT,
        {
          keys: [key],
          arguments: [String(this.now()), String(RATE_LIMIT_WINDOW_MS)]
        }
      );
      return undefined;
    }, undefined);
  }

  async clear(key: string): Promise<void> {
    if (this.options.memoryFallback) {
      await this.memoryStore.clear(key);
      return;
    }

    await this.withRedis(async (client) => {
      await client.del(key);
      return undefined;
    }, undefined);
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
      eval: (script, options) => client.eval(script, options),
      del: (key) => client.del(key)
    };
  }
  : undefined;

export const loginRateLimitService: LoginRateLimitStore = new LoginRateLimitService({
  createRedisClient: productionRedisClientFactory,
  memoryFallback: process.env.NODE_ENV === 'test' && !env.APP_REDIS_URL
});

export const LOGIN_ATTEMPT_LIMIT = RATE_LIMIT_ATTEMPT_LIMIT;
export const LOGIN_ATTEMPT_WINDOW_MS = RATE_LIMIT_WINDOW_MS;
