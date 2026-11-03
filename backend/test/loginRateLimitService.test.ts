import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { PrismaClient } from '@prisma/client';
import { buildApp } from '../src/app';
import { env } from '../src/config/env';
import { authService } from '../src/services/authService';
import {
  loginRateLimitService,
  LoginRateLimitRedisClient,
  LoginRateLimitUnavailableError,
  LoginRateLimitService
} from '../src/services/loginRateLimitService';
import { whatsappDeliveryService } from '../src/services/whatsappDeliveryService';
import { whatsappInboundProcessingService } from '../src/services/whatsappInboundProcessingService';

interface SortedSetState {
  scores: Map<string, number>;
  expiresAt: number;
}

type Limiter = Pick<LoginRateLimitService, 'admitAttempt' | 'finalizeAttempt'>;

class FakeRedisServer {
  readonly sortedSets = new Map<string, SortedSetState>();
  connectFailures = 0;
  evalFailures = 0;
  available = true;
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
        const [nowArgument, windowArgument, thirdArgument, fourthArgument] = options.arguments;
        const now = Number(nowArgument);
        const windowMs = Number(windowArgument);
        let state = this.sortedSets.get(key);
        if (state && state.expiresAt <= this.now()) {
          this.sortedSets.delete(key);
          state = undefined;
        }

        if (script.includes('-- login-rate-limit-admit')) {
          if (state) {
            for (const [member, score] of state.scores) {
              if (score <= now - windowMs) state.scores.delete(member);
            }
          }
          if ((state?.scores.size ?? 0) >= Number(thirdArgument)) return 0;
          state ??= { scores: new Map(), expiresAt: 0 };
          state.scores.set(`pending:${fourthArgument}`, now);
          state.expiresAt = now + windowMs;
          this.sortedSets.set(key, state);
          return fourthArgument;
        }

        if (!script.includes('-- login-rate-limit-finalize')) {
          throw new Error('unexpected login rate-limit script');
        }
        const reservationId = thirdArgument;
        const succeeded = fourthArgument === '1';
        const pendingMember = `pending:${reservationId}`;
        const score = state?.scores.get(pendingMember);
        if (score === undefined) return 0;
        if (score <= now - windowMs) {
          state?.scores.delete(pendingMember);
          if (state?.scores.size === 0) this.sortedSets.delete(key);
          return 0;
        }
        state?.scores.delete(pendingMember);
        if (succeeded) {
          for (const member of state?.scores.keys() ?? []) {
            if (member.startsWith('failed:')) state?.scores.delete(member);
          }
        } else {
          state?.scores.set(`failed:${reservationId}`, score);
        }
        if (state?.scores.size === 0) this.sortedSets.delete(key);
        return 1;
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

const admit = async (limiter: Limiter, key: string): Promise<string | null> =>
  limiter.admitAttempt(key);

test('admits five attempts and rejects the sixth within the 15-minute window', async () => {
  let time = 1_000_000;
  const now = () => time;
  const server = new FakeRedisServer(now);
  const limiter = createRedisLimiter(server, now);

  for (let attempt = 0; attempt < 5; attempt += 1) {
    assert.ok(await admit(limiter, 'ip:user'));
  }
  assert.strictEqual(await admit(limiter, 'ip:user'), null);
});

test('expires admitted attempts at the exact 15-minute cutoff', async () => {
  let time = 2_000_000;
  const now = () => time;
  const server = new FakeRedisServer(now);
  const limiter = createRedisLimiter(server, now);

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const reservationId = await admit(limiter, 'ip:user');
    assert.ok(reservationId);
    await limiter.finalizeAttempt('ip:user', reservationId, false);
  }
  time += 15 * 60 * 1000 - 1;
  assert.strictEqual(await admit(limiter, 'ip:user'), null);
  time += 1;
  assert.ok(await admit(limiter, 'ip:user'));
});

test('memory fallback clears prior failures on success but preserves other pending reservations', async () => {
  let time = 3_000_000;
  const limiter = new LoginRateLimitService({
    memoryFallback: true,
    now: () => time
  });

  const previousFailure = await limiter.admitAttempt('ip:user');
  assert.ok(previousFailure);
  await limiter.finalizeAttempt('ip:user', previousFailure, false);
  const successfulReservation = await limiter.admitAttempt('ip:user');
  assert.ok(successfulReservation);
  const pendingReservations: string[] = [];
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const reservationId = await limiter.admitAttempt('ip:user');
    assert.ok(reservationId);
    pendingReservations.push(reservationId);
  }
  assert.strictEqual(await limiter.admitAttempt('ip:user'), null);

  await limiter.finalizeAttempt('ip:user', successfulReservation, true);
  for (const pendingReservation of pendingReservations) {
    await limiter.finalizeAttempt('ip:user', pendingReservation, false);
  }

  assert.ok(await limiter.admitAttempt('ip:user'));
  assert.ok(await limiter.admitAttempt('ip:user'));
  assert.strictEqual(await limiter.admitAttempt('ip:user'), null);
  time += 15 * 60 * 1000;
  assert.ok(await limiter.admitAttempt('ip:user'));
});

test('one successful request finalizes without removing other pending reservations', async () => {
  const now = () => 4_000_000;
  const server = new FakeRedisServer(now);
  const limiter = createRedisLimiter(server, now);

  const reservations: string[] = [];
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const reservationId = await limiter.admitAttempt('ip:user');
    assert.ok(reservationId);
    reservations.push(reservationId);
  }
  assert.strictEqual(await limiter.admitAttempt('ip:user'), null);

  await limiter.finalizeAttempt('ip:user', reservations[0], true);
  assert.ok(await limiter.admitAttempt('ip:user'));
  assert.strictEqual(await limiter.admitAttempt('ip:user'), null);
  for (const reservationId of reservations.slice(1)) {
    await limiter.finalizeAttempt('ip:user', reservationId, false);
  }
  assert.strictEqual(await limiter.admitAttempt('ip:user'), null);
});

test('successful login clears earlier failures while preserving other pending reservations', async () => {
  const now = () => 4_250_000;
  const server = new FakeRedisServer(now);
  const limiter = createRedisLimiter(server, now);
  const previousFailure = await limiter.admitAttempt('ip:user');
  assert.ok(previousFailure);
  await limiter.finalizeAttempt('ip:user', previousFailure, false);

  const reservations: string[] = [];
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const reservationId = await limiter.admitAttempt('ip:user');
    assert.ok(reservationId);
    reservations.push(reservationId);
  }
  assert.strictEqual(await limiter.admitAttempt('ip:user'), null);

  await limiter.finalizeAttempt('ip:user', reservations[0], true);
  const state = server.sortedSets.get('ip:user');
  assert.ok(state);
  assert.equal(state.scores.has(`pending:${reservations[0]}`), false);
  assert.equal(state.scores.has(`failed:${previousFailure}`), false);
  for (const reservationId of reservations.slice(1)) {
    assert.equal(state.scores.has(`pending:${reservationId}`), true);
  }
  await limiter.finalizeAttempt('ip:user', reservations[1], false);
  assert.ok(await limiter.admitAttempt('ip:user'));
  assert.ok(await limiter.admitAttempt('ip:user'));
  assert.strictEqual(await limiter.admitAttempt('ip:user'), null);
});

test('concurrent successful and failed finalizations preserve pending reservations and the limit', async () => {
  const now = () => 4_375_000;
  const server = new FakeRedisServer(now);
  const limiter = createRedisLimiter(server, now);
  const reservations = await Promise.all(
    Array.from({ length: 5 }, () => limiter.admitAttempt('ip:user'))
  );
  assert.ok(reservations.every((reservationId): reservationId is string => reservationId !== null));
  assert.strictEqual(await limiter.admitAttempt('ip:user'), null);

  await Promise.all([
    limiter.finalizeAttempt('ip:user', reservations[0], false),
    limiter.finalizeAttempt('ip:user', reservations[1], false),
    limiter.finalizeAttempt('ip:user', reservations[2], true),
    limiter.finalizeAttempt('ip:user', reservations[3], false),
    limiter.finalizeAttempt('ip:user', reservations[4], false)
  ]);
  assert.ok(await limiter.admitAttempt('ip:user'));
  assert.ok(await limiter.admitAttempt('ip:user'));
  assert.ok(await limiter.admitAttempt('ip:user'));
  assert.strictEqual(await limiter.admitAttempt('ip:user'), null);
});

test('concurrent successful finalizations remove only their own reservations', async () => {
  const now = () => 4_500_000;
  const server = new FakeRedisServer(now);
  const limiter = createRedisLimiter(server, now);
  const reservations = await Promise.all(
    Array.from({ length: 5 }, () => limiter.admitAttempt('ip:user'))
  );
  assert.ok(reservations.every((reservationId): reservationId is string => reservationId !== null));
  assert.strictEqual(await limiter.admitAttempt('ip:user'), null);

  await Promise.all(
    reservations.map(reservationId => limiter.finalizeAttempt('ip:user', reservationId, true))
  );
  assert.ok(await limiter.admitAttempt('ip:user'));
});

test('duplicate finalization is idempotent and cannot change a failed reservation to successful', async () => {
  const now = () => 4_750_000;
  const server = new FakeRedisServer(now);
  const limiter = createRedisLimiter(server, now);
  const failedReservation = await limiter.admitAttempt('ip:user');
  assert.ok(failedReservation);

  await limiter.finalizeAttempt('ip:user', failedReservation, false);
  await limiter.finalizeAttempt('ip:user', failedReservation, false);
  await limiter.finalizeAttempt('ip:user', failedReservation, true);
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const reservationId = await limiter.admitAttempt('ip:user');
    assert.ok(reservationId);
  }
  assert.strictEqual(await limiter.admitAttempt('ip:user'), null);

  const successfulServer = new FakeRedisServer(now);
  const successfulLimiter = createRedisLimiter(successfulServer, now);
  const successfulReservation = await successfulLimiter.admitAttempt('ip:user');
  assert.ok(successfulReservation);
  await successfulLimiter.finalizeAttempt('ip:user', successfulReservation, true);
  await successfulLimiter.finalizeAttempt('ip:user', successfulReservation, false);
  for (let attempt = 0; attempt < 5; attempt += 1) {
    assert.ok(await successfulLimiter.admitAttempt('ip:user'));
  }
  assert.strictEqual(await successfulLimiter.admitAttempt('ip:user'), null);
});

test('expired pending reservations cannot be finalized back into the rolling window', async () => {
  let time = 4_900_000;
  const now = () => time;
  const server = new FakeRedisServer(now);
  const limiter = createRedisLimiter(server, now);
  const expiredReservation = await limiter.admitAttempt('ip:user');
  assert.ok(expiredReservation);

  time += 10 * 60 * 1000;
  const newerReservation = await limiter.admitAttempt('ip:user');
  assert.ok(newerReservation);
  time += 5 * 60 * 1000;
  await limiter.finalizeAttempt('ip:user', expiredReservation, false);

  const additionalReservations = await Promise.all(
    Array.from({ length: 4 }, () => limiter.admitAttempt('ip:user'))
  );
  assert.ok(additionalReservations.every((reservationId): reservationId is string => reservationId !== null));
  assert.strictEqual(await limiter.admitAttempt('ip:user'), null);
});

test('abandoned pending reservations expire and do not block admission forever', async () => {
  let time = 4_950_000;
  const now = () => time;
  const server = new FakeRedisServer(now);
  const limiter = createRedisLimiter(server, now);
  for (let attempt = 0; attempt < 5; attempt += 1) {
    assert.ok(await limiter.admitAttempt('ip:user'));
  }
  assert.strictEqual(await limiter.admitAttempt('ip:user'), null);

  time += 15 * 60 * 1000;
  assert.ok(await limiter.admitAttempt('ip:user'));
});

test('concurrent admission requests never admit more than five attempts', async () => {
  const now = () => 5_000_000;
  const server = new FakeRedisServer(now);
  const limiter = createRedisLimiter(server, now);

  const admissions = await Promise.all(
    Array.from({ length: 25 }, () => limiter.admitAttempt('ip:user'))
  );
  assert.strictEqual(admissions.filter((reservationId) => reservationId !== null).length, 5);
  assert.strictEqual(admissions.filter((reservationId) => reservationId === null).length, 20);
});

test('fails closed when no Redis client or explicit memory fallback is configured', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const limiter = new LoginRateLimitService();

  await assert.rejects(limiter.admitAttempt('ip:user'), LoginRateLimitUnavailableError);
});

test('fails closed when Redis rejects the atomic admission operation', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const now = () => 5_500_000;
  const server = new FakeRedisServer(now);
  server.evalFailures = 1;
  const limiter = createRedisLimiter(server, now);

  await assert.rejects(limiter.admitAttempt('ip:user'), LoginRateLimitUnavailableError);
  assert.ok(await limiter.admitAttempt('ip:user'));
});

test('fails closed when Redis rejects reservation finalization', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const now = () => 5_750_000;
  const server = new FakeRedisServer(now);
  const limiter = createRedisLimiter(server, now);
  const reservations: string[] = [];
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const reservationId = await limiter.admitAttempt('ip:user');
    assert.ok(reservationId);
    reservations.push(reservationId);
  }
  server.evalFailures = 1;

  await assert.rejects(
    limiter.finalizeAttempt('ip:user', reservations[0], false),
    LoginRateLimitUnavailableError
  );
  assert.strictEqual(await limiter.admitAttempt('ip:user'), null);
});

test('recovers after an established Redis connection drops', async (t) => {
  const warning = t.mock.method(console, 'warn', () => {});
  const now = () => 6_000_000;
  const server = new FakeRedisServer(now);
  const limiter = createRedisLimiter(server, now);

  const reservationId = await limiter.admitAttempt('ip:user');
  assert.ok(reservationId);
  server.available = false;
  await assert.rejects(limiter.admitAttempt('ip:user'), LoginRateLimitUnavailableError);
  await assert.rejects(limiter.finalizeAttempt('ip:user', reservationId, false), LoginRateLimitUnavailableError);
  assert.strictEqual(warning.mock.callCount(), 1);
  server.available = true;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    assert.ok(await limiter.admitAttempt('ip:user'));
  }
  assert.strictEqual(await limiter.admitAttempt('ip:user'), null);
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

  await assert.rejects(limiter.admitAttempt('ip:user'), LoginRateLimitUnavailableError);
  for (let attempt = 0; attempt < 5; attempt += 1) {
    assert.ok(await limiter.admitAttempt('ip:user'));
  }
  assert.strictEqual(await limiter.admitAttempt('ip:user'), null);
  assert.ok(factoryCalls >= 2);
});

test('separate limiter instances share counters through the same fake backing store', async () => {
  const now = () => 8_000_000;
  const server = new FakeRedisServer(now);
  const firstLimiter = createRedisLimiter(server, now);
  const secondLimiter = createRedisLimiter(server, now);

  const reservations: string[] = [];
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const reservationId = await firstLimiter.admitAttempt('ip:user');
    assert.ok(reservationId);
    reservations.push(reservationId);
  }
  assert.strictEqual(await secondLimiter.admitAttempt('ip:user'), null);
  await secondLimiter.finalizeAttempt('ip:user', reservations[0], true);
  assert.ok(await firstLimiter.admitAttempt('ip:user'));
});

async function loginRateLimitKeyForPeer(
  t: TestContext,
  remoteAddress: string,
  forwardedFor: string,
  trustedProxyIp: string | undefined = '172.23.0.2'
): Promise<{ admittedKey: string; admissionCount: number }> {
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

  let admittedKey = '';
  const admissionMock = t.mock.method(loginRateLimitService, 'admitAttempt', async key => {
    admittedKey = key;
    return 'proxy-test-reservation';
  });
  t.mock.method(loginRateLimitService, 'finalizeAttempt', async () => undefined);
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
    admittedKey,
    admissionCount: admissionMock.mock.callCount()
  };
}

test('uses forwarded client IP only when the peer is the designated Caddy proxy', async t => {
  const result = await loginRateLimitKeyForPeer(
    t,
    '172.23.0.2',
    '198.51.100.24'
  );
  assert.strictEqual(result.admittedKey, '198.51.100.24:proxy-test-user');
  assert.strictEqual(result.admissionCount, 1);
});

test('ignores a spoofed forwarded IP from an untrusted peer', async t => {
  const result = await loginRateLimitKeyForPeer(
    t,
    '172.23.0.6',
    '198.51.100.24'
  );
  assert.strictEqual(result.admittedKey, '172.23.0.6:proxy-test-user');
  assert.strictEqual(result.admissionCount, 1);
});

test('does not trust forwarded IP when no proxy is configured', async t => {
  const result = await loginRateLimitKeyForPeer(
    t,
    '172.23.0.6',
    '198.51.100.24',
    undefined
  );
  assert.strictEqual(result.admittedKey, '172.23.0.6:proxy-test-user');
});
