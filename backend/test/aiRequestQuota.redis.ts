import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createClient, type RedisClientType } from 'redis';
import { AIRequestQuotaRedisClient, AIRequestQuotaService } from '../src/services/aiRequestQuotaService';
import { parseDedicatedTestUrl } from './aiQuotaRedisUrl';

const TEST_REDIS_URL_ENV = 'AI_QUOTA_TEST_REDIS_URL';
const testRedisUrl = process.env[TEST_REDIS_URL_ENV];

const redisUrl = parseDedicatedTestUrl(testRedisUrl, process.env.APP_REDIS_URL).toString();
const createdKeys = new Set<string>();
const serviceClients: RedisClientType[] = [];

function createQuotaService(now: () => number): AIRequestQuotaService {
  return new AIRequestQuotaService({
    now,
    createRedisClient: () => {
      const client = createClient({
        url: redisUrl,
        socket: {
          connectTimeout: 1_000,
          socketTimeout: 1_000,
          reconnectStrategy: false
        }
      });
      serviceClients.push(client);
      const wrapped: AIRequestQuotaRedisClient = {
        on: (event, listener) => {
          client.on(event, listener);
        },
        connect: () => client.connect(),
        eval: (script, options) => {
          for (const key of options.keys) createdKeys.add(key);
          return client.eval(script, options);
        },
        destroy: () => client.destroy()
      };
      return wrapped;
    }
  });
}

function redisTimeMilliseconds(time: readonly string[]): number {
  if (time.length !== 2) throw new Error('Redis TIME returned an unexpected result.');
  return Number(time[0]) * 1000 + Math.floor(Number(time[1]) / 1000);
}

test('executes AI quota Lua against an isolated Redis test database', async () => {
  const inspector = createClient({
    url: redisUrl,
    socket: {
      connectTimeout: 1_000,
      socketTimeout: 1_000,
      reconnectStrategy: false
    }
  });

  try {
    await inspector.connect();
    const identity = `ai-quota-real-test-${randomUUID()}`;
    const first = createQuotaService(() => Date.UTC(2001, 0, 1));
    const second = createQuotaService(() => Date.UTC(2099, 0, 1));

    for (let attempt = 0; attempt < 9; attempt += 1) {
      assert.strictEqual(await first.consume('whatsapp', `${identity}-boundary`), true);
    }
    assert.strictEqual(await second.consume('whatsapp', `${identity}-boundary`), true);
    assert.strictEqual(await first.consume('whatsapp', `${identity}-boundary`), false);

    const boundaryKey = [...createdKeys][0];
    assert.match(boundaryKey, /^ai-fallback:v1:[a-f0-9]{64}$/);
    assert.strictEqual(boundaryKey.includes(identity), false);
    assert.strictEqual(await inspector.zCard(boundaryKey), 10);

    const expiryIdentity = `${identity}-expiry`;
    assert.strictEqual(await first.consume('whatsapp', expiryIdentity), true);
    const expiryKey = [...createdKeys].find(key => key !== boundaryKey);
    assert.ok(expiryKey);
    const serverTimeBeforeSeed = redisTimeMilliseconds(await inspector.time());
    await inspector.zAdd(expiryKey, {
      score: serverTimeBeforeSeed - 15 * 60 * 1000 - 1,
      value: 'expired-test-entry'
    });

    assert.strictEqual(await second.consume('whatsapp', expiryIdentity), true);
    const expiryEntries = await inspector.zRangeWithScores(expiryKey, 0, -1);
    assert.strictEqual(expiryEntries.length, 2);
    assert.strictEqual(expiryEntries.some(entry => entry.value === 'expired-test-entry'), false);

    const concurrentIdentity = `${identity}-concurrent`;
    const concurrentResults = await Promise.all(
      Array.from({ length: 30 }, (_, index) =>
        (index % 2 === 0 ? first : second).consume('whatsapp', concurrentIdentity)
      )
    );
    assert.strictEqual(concurrentResults.filter(Boolean).length, 10);
    const concurrentKey = [...createdKeys].find(
      key => key !== boundaryKey && key !== expiryKey
    );
    assert.ok(concurrentKey);
    assert.strictEqual(await inspector.zCard(concurrentKey), 10);

    const clockIdentity = `${identity}-clock`;
    for (let attempt = 0; attempt < 10; attempt += 1) {
      assert.strictEqual(
        await (attempt % 2 === 0 ? first : second).consume('whatsapp', clockIdentity),
        true
      );
    }
    assert.strictEqual(await first.consume('whatsapp', clockIdentity), false);
    const clockKey = [...createdKeys].find(
      key => key !== boundaryKey && key !== expiryKey && key !== concurrentKey
    );
    assert.ok(clockKey);
    const entries = await inspector.zRangeWithScores(clockKey, 0, -1);
    const serverTime = redisTimeMilliseconds(await inspector.time());
    assert.strictEqual(entries.length, 10);
    for (const entry of entries) {
      assert.ok(Math.abs(entry.score - serverTime) < 10_000);
    }
  } finally {
    for (const key of createdKeys) {
      await inspector.del(key).catch(() => 0);
    }
    for (const client of serviceClients) {
      client.destroy();
    }
    inspector.destroy();
  }
});
