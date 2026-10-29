import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { PrismaClient } from '@prisma/client';
import { buildApp } from '../src/app';
import { env } from '../src/config/env';
import { authService } from '../src/services/authService';
import {
  loginRateLimitService,
  LoginRateLimitRedisClient,
  LoginRateLimitService
} from '../src/services/loginRateLimitService';
import { whatsappDeliveryService } from '../src/services/whatsappDeliveryService';
import { whatsappInboundProcessingService } from '../src/services/whatsappInboundProcessingService';

interface SortedSetState {
  scores: Map<string, number>;
  expiresAt: number;
}

class FakeRedisServer {
  readonly sortedSets = new Map<string, SortedSetState>();
  connectFailures = 0;
  evalFailures = 0;
  available = true;
  private memberId = 0;
  clientCount = 0;

  constructor(private readonly now: () => number) {}

  createClient(): LoginRateLimitRedisClient {
    let connected = false;
    this.clientCount += 1;
    return {
      on: () => {},
      connect: async () => {
        if (this.connectFailures > 0) {
          this.connectFailures -= 1;
          throw new Error('fake Redis connection failure');
        }
        connected = true;
      },
      eval: async (script, options) => {
        if (!connected) throw new Error('fake Redis client is disconnected');
        if (!this.available) throw new Error('fake Redis connection dropped');
        if (this.evalFailures > 0) {
          this.evalFailures -= 1;
          throw new Error('fake Redis operation failure');
        }

        const [key] = options.keys;
        const [nowArgument, windowArgument, limitArgument] = options.arguments;
        const now = Number(nowArgument);
        const windowMs = Number(windowArgument);
        let state = this.sortedSets.get(key);
        if (state && state.expiresAt <= this.now()) {
          this.sortedSets.delete(key);
          state = undefined;
        }

        if (script.includes("redis.call('ZADD'")) {
          state ??= { scores: new Map(), expiresAt: 0 };
          for (const [member, score] of state.scores) {
            if (score <= now - windowMs) state.scores.delete(member);
          }
          state.scores.set(String(++this.memberId), now);
          state.expiresAt = now + windowMs;
          this.sortedSets.set(key, state);
          return state.scores.size;
        }

        if (state) {
          for (const [member, score] of state.scores) {
            if (score <= now - windowMs) state.scores.delete(member);
          }
        }
        return state && state.scores.size >= Number(limitArgument) ? 1 : 0;
      },
      del: async (key) => Number(this.sortedSets.delete(key))
    };
  }
}

const createRedisLimiter = (server: FakeRedisServer, now: () => number) =>
  new LoginRateLimitService({
    createRedisClient: () => server.createClient(),
    now
  });

test('enforces five failures within the 15-minute window', async () => {
  let time = 1_000_000;
  const now = () => time;
  const server = new FakeRedisServer(now);
  const limiter = createRedisLimiter(server, now);

  for (let attempt = 0; attempt < 4; attempt += 1) {
    await limiter.recordFailure('ip:user');
    assert.strictEqual(await limiter.isBlocked('ip:user'), false);
  }
  await limiter.recordFailure('ip:user');
  assert.strictEqual(await limiter.isBlocked('ip:user'), true);
});

test('expires failures at the exact 15-minute cutoff', async () => {
  let time = 2_000_000;
  const now = () => time;
  const server = new FakeRedisServer(now);
  const limiter = createRedisLimiter(server, now);

  for (let attempt = 0; attempt < 5; attempt += 1) {
    await limiter.recordFailure('ip:user');
  }
  time += 15 * 60 * 1000 - 1;
  assert.strictEqual(await limiter.isBlocked('ip:user'), true);
  time += 1;
  assert.strictEqual(await limiter.isBlocked('ip:user'), false);
});

test('memory fallback enforces the same threshold, expiry, and clear behavior', async () => {
  let time = 3_000_000;
  const limiter = new LoginRateLimitService({
    memoryFallback: true,
    now: () => time
  });

  for (let attempt = 0; attempt < 5; attempt += 1) {
    await limiter.recordFailure('ip:user');
  }
  assert.strictEqual(await limiter.isBlocked('ip:user'), true);
  await limiter.clear('ip:user');
  assert.strictEqual(await limiter.isBlocked('ip:user'), false);

  for (let attempt = 0; attempt < 5; attempt += 1) {
    await limiter.recordFailure('ip:user');
  }
  time += 15 * 60 * 1000;
  assert.strictEqual(await limiter.isBlocked('ip:user'), false);
});

test('clear removes the Redis-backed counter after a successful login', async () => {
  const now = () => 4_000_000;
  const server = new FakeRedisServer(now);
  const limiter = createRedisLimiter(server, now);

  for (let attempt = 0; attempt < 5; attempt += 1) {
    await limiter.recordFailure('ip:user');
  }
  assert.strictEqual(await limiter.isBlocked('ip:user'), true);
  await limiter.clear('ip:user');
  assert.strictEqual(await limiter.isBlocked('ip:user'), false);
});

test('concurrent failure recordings preserve every increment in the fake store', async () => {
  const now = () => 5_000_000;
  const server = new FakeRedisServer(now);
  const limiter = createRedisLimiter(server, now);

  await Promise.all(
    Array.from({ length: 5 }, () => limiter.recordFailure('ip:user'))
  );
  assert.strictEqual(await limiter.isBlocked('ip:user'), true);
});

test('recovers after an established Redis connection drops', async (t) => {
  const warning = t.mock.method(console, 'warn', () => {});
  const now = () => 6_000_000;
  const server = new FakeRedisServer(now);
  const limiter = createRedisLimiter(server, now);

  assert.strictEqual(await limiter.isBlocked('ip:user'), false);
  server.available = false;
  assert.strictEqual(await limiter.isBlocked('ip:user'), false);
  assert.strictEqual(await limiter.isBlocked('ip:user'), false);
  assert.strictEqual(warning.mock.callCount(), 1);
  server.available = true;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    await limiter.recordFailure('ip:user');
  }
  assert.strictEqual(await limiter.isBlocked('ip:user'), true);
  assert.strictEqual(server.clientCount, 1);
});

test('retries Redis initialization after a connection failure', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const now = () => 7_000_000;
  const server = new FakeRedisServer(now);
  server.connectFailures = 1;
  let factoryCalls = 0;
  const limiter = new LoginRateLimitService({
    createRedisClient: () => {
      factoryCalls += 1;
      return server.createClient();
    },
    now
  });

  assert.strictEqual(await limiter.isBlocked('ip:user'), false);
  for (let attempt = 0; attempt < 5; attempt += 1) {
    await limiter.recordFailure('ip:user');
  }
  assert.strictEqual(await limiter.isBlocked('ip:user'), true);
  assert.ok(factoryCalls >= 2);
});

test('separate limiter instances share counters through the same fake backing store', async () => {
  const now = () => 8_000_000;
  const server = new FakeRedisServer(now);
  const firstLimiter = createRedisLimiter(server, now);
  const secondLimiter = createRedisLimiter(server, now);

  for (let attempt = 0; attempt < 5; attempt += 1) {
    await firstLimiter.recordFailure('ip:user');
  }
  assert.strictEqual(await secondLimiter.isBlocked('ip:user'), true);
  await secondLimiter.clear('ip:user');
  assert.strictEqual(await firstLimiter.isBlocked('ip:user'), false);
});

async function loginRateLimitKeyForPeer(
  t: TestContext,
  remoteAddress: string,
  forwardedFor: string,
  trustedProxyIp: string | undefined = '172.23.0.2'
): Promise<{ blockedKey: string; recordedKey: string; blockChecks: number; failuresRecorded: number }> {
  const originalTrustedProxyIp = env.TRUSTED_PROXY_IP;
  const originalWhatsappConfig = {
    phoneNumberId: env.WHATSAPP_PHONE_NUMBER_ID,
    accessToken: env.WHATSAPP_ACCESS_TOKEN,
    verifyToken: env.WHATSAPP_VERIFY_TOKEN,
    appSecret: env.META_APP_SECRET,
    evolutionUrl: env.EVOLUTION_API_URL,
    evolutionKey: env.EVOLUTION_API_KEY,
    evolutionInstance: env.EVOLUTION_INSTANCE,
    evolutionSecret: env.EVOLUTION_WEBHOOK_SECRET
  };
  env.WHATSAPP_PHONE_NUMBER_ID = undefined;
  env.WHATSAPP_ACCESS_TOKEN = undefined;
  env.WHATSAPP_VERIFY_TOKEN = undefined;
  env.META_APP_SECRET = undefined;
  env.EVOLUTION_API_URL = undefined;
  env.EVOLUTION_API_KEY = undefined;
  env.EVOLUTION_INSTANCE = undefined;
  env.EVOLUTION_WEBHOOK_SECRET = undefined;
  env.TRUSTED_PROXY_IP = trustedProxyIp;
  t.after(() => {
    env.TRUSTED_PROXY_IP = originalTrustedProxyIp;
    env.WHATSAPP_PHONE_NUMBER_ID = originalWhatsappConfig.phoneNumberId;
    env.WHATSAPP_ACCESS_TOKEN = originalWhatsappConfig.accessToken;
    env.WHATSAPP_VERIFY_TOKEN = originalWhatsappConfig.verifyToken;
    env.META_APP_SECRET = originalWhatsappConfig.appSecret;
    env.EVOLUTION_API_URL = originalWhatsappConfig.evolutionUrl;
    env.EVOLUTION_API_KEY = originalWhatsappConfig.evolutionKey;
    env.EVOLUTION_INSTANCE = originalWhatsappConfig.evolutionInstance;
    env.EVOLUTION_WEBHOOK_SECRET = originalWhatsappConfig.evolutionSecret;
  });

  let blockedKey = '';
  let recordedKey = '';
  const isBlockedMock = t.mock.method(loginRateLimitService, 'isBlocked', async key => {
    blockedKey = key;
    return false;
  });
  const recordFailureMock = t.mock.method(loginRateLimitService, 'recordFailure', async key => {
    recordedKey = key;
  });
  t.mock.method(authService, 'validateLogin', async () => false);
  t.mock.method(PrismaClient.prototype, '$disconnect', async () => {});
  t.mock.method(whatsappInboundProcessingService, 'stop', async () => {});
  t.mock.method(whatsappDeliveryService, 'stop', async () => {});

  const app = buildApp();
  try {
    const response = await app.inject({
      method: 'POST',
      url: '/admin/login',
      remoteAddress,
      headers: {
        origin: env.CORS_ORIGIN,
        'x-forwarded-for': forwardedFor
      },
      payload: { username: 'proxy-test-user', password: 'not-a-real-password' }
    });
    assert.strictEqual(response.statusCode, 401);
  } finally {
    await app.close();
  }
  return {
    blockedKey,
    recordedKey,
    blockChecks: isBlockedMock.mock.callCount(),
    failuresRecorded: recordFailureMock.mock.callCount()
  };
}

test('uses forwarded client IP only when the peer is the designated Caddy proxy', async t => {
  const result = await loginRateLimitKeyForPeer(
    t,
    '172.23.0.2',
    '198.51.100.24'
  );
  assert.strictEqual(result.blockedKey, '198.51.100.24:proxy-test-user');
  assert.strictEqual(result.recordedKey, '198.51.100.24:proxy-test-user');
  assert.strictEqual(result.blockChecks, 1);
  assert.strictEqual(result.failuresRecorded, 1);
});

test('ignores a spoofed forwarded IP from an untrusted peer', async t => {
  const result = await loginRateLimitKeyForPeer(
    t,
    '172.23.0.6',
    '198.51.100.24'
  );
  assert.strictEqual(result.blockedKey, '172.23.0.6:proxy-test-user');
  assert.strictEqual(result.recordedKey, '172.23.0.6:proxy-test-user');
  assert.strictEqual(result.blockChecks, 1);
  assert.strictEqual(result.failuresRecorded, 1);
});

test('does not trust forwarded IP when no proxy is configured', async t => {
  const result = await loginRateLimitKeyForPeer(
    t,
    '172.23.0.6',
    '198.51.100.24',
    undefined
  );
  assert.strictEqual(result.blockedKey, '172.23.0.6:proxy-test-user');
  assert.strictEqual(result.recordedKey, '172.23.0.6:proxy-test-user');
});
