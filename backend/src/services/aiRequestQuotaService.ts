import { createHmac, randomUUID } from 'node:crypto';
import { createClient } from 'redis';
import { env } from '../config/env';

export const AI_REQUEST_LIMIT = 10;
export const AI_REQUEST_WINDOW_MS = 15 * 60 * 1000;

const REDIS_FAILURE_COOLDOWN_MS = 5_000;
const DEGRADED_LOG_INTERVAL_MS = 60 * 1000;
const AI_QUOTA_SCRIPT = `
  local key = KEYS[1]
  local redisTime = redis.call('TIME')
  local now = tonumber(redisTime[1]) * 1000 + math.floor(tonumber(redisTime[2]) / 1000)
  local windowMs = tonumber(ARGV[1])
  local limit = tonumber(ARGV[2])
  local member = ARGV[3]

  redis.call('ZREMRANGEBYSCORE', key, '-inf', now - windowMs)
  if redis.call('ZCARD', key) >= limit then
    return 0
  end

  redis.call('ZADD', key, now, member)
  redis.call('PEXPIRE', key, windowMs)
  return 1
`;

export interface AIRequestQuotaRedisClient {
  on(event: 'error', listener: (error: Error) => void): void;
  connect(): Promise<unknown>;
  eval(script: string, options: { keys: string[]; arguments: string[] }): Promise<unknown>;
  destroy(): void;
}

export interface AIRequestQuotaServiceOptions {
  createRedisClient?: () => AIRequestQuotaRedisClient;
  now?: () => number;
}

export class AIRequestQuotaService {
  private client: AIRequestQuotaRedisClient | null = null;
  private initPromise: Promise<AIRequestQuotaRedisClient | null> | null = null;
  private unavailableUntil = 0;
  private lastDegradedLogAt: number | undefined;
  private readonly now: () => number;

  constructor(private readonly options: AIRequestQuotaServiceOptions = {}) {
    this.now = options.now ?? Date.now;
  }

  private logDegraded(category: string): void {
    const now = this.now();
    if (
      this.lastDegradedLogAt !== undefined &&
      now - this.lastDegradedLogAt < DEGRADED_LOG_INTERVAL_MS
    ) {
      return;
    }
    this.lastDegradedLogAt = now;
    console.warn(`[ai-request-quota] ${category}; AI fallback is disabled.`);
  }

  private markUnavailable(client?: AIRequestQuotaRedisClient): void {
    if (client && this.client && this.client !== client) {
      client.destroy();
      return;
    }
    this.client = null;
    this.unavailableUntil = this.now() + REDIS_FAILURE_COOLDOWN_MS;
    client?.destroy();
  }

  private async getClient(): Promise<AIRequestQuotaRedisClient | null> {
    if (this.client) return this.client;
    if (this.now() < this.unavailableUntil) return null;
    if (this.initPromise) return this.initPromise;
    const createRedisClient = this.options.createRedisClient;
    if (!createRedisClient) return null;

    const pending = (async () => {
      let client: AIRequestQuotaRedisClient | undefined;
      try {
        client = createRedisClient();
        client.on('error', () => {
          this.markUnavailable(client);
          this.logDegraded('Redis connection error');
        });
        await client.connect();
        this.client = client;
        return client;
      } catch {
        this.markUnavailable(client);
        this.logDegraded('Redis connection unavailable');
        return null;
      }
    })();

    this.initPromise = pending;
    try {
      return await pending;
    } finally {
      if (this.initPromise === pending) this.initPromise = null;
    }
  }

  async consume(channel: string, senderId: string): Promise<boolean> {
    if (!channel.trim() || !senderId.trim()) return false;

    const client = await this.getClient();
    if (!client) return false;

    const key = `ai-fallback:v1:${createHmac('sha256', env.JWT_SECRET)
      .update(JSON.stringify([channel, senderId]))
      .digest('hex')}`;

    try {
      const result = await client.eval(AI_QUOTA_SCRIPT, {
        keys: [key],
        arguments: [
          String(AI_REQUEST_WINDOW_MS),
          String(AI_REQUEST_LIMIT),
          randomUUID()
        ]
      });
      return Number(result) === 1;
    } catch {
      this.markUnavailable(client);
      this.logDegraded('Redis quota operation failed');
      return false;
    }
  }
}

const productionRedisClientFactory = env.APP_REDIS_URL
  ? (): AIRequestQuotaRedisClient => {
    const client = createClient({
      url: env.APP_REDIS_URL,
      socket: {
        connectTimeout: 1_000,
        reconnectStrategy: false
      }
    });
    return {
      on: (event, listener) => {
        client.on(event, listener);
      },
      connect: () => client.connect(),
      eval: (script, options) => client.eval(script, options),
      destroy: () => client.destroy()
    };
  }
  : undefined;

export const aiRequestQuotaService = new AIRequestQuotaService({
  createRedisClient: productionRedisClientFactory
});
