import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LoginRateLimitRedisClient,
  LoginRateLimitService
} from '../src/services/loginRateLimitService';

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
