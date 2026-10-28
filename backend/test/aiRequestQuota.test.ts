import test from 'node:test';
import assert from 'node:assert/strict';
import { PrismaClient, type Prisma } from '@prisma/client';
import { env } from '../src/config/env';
import { aiFallbackService } from '../src/ai/aiFallbackService';
import { processMessage } from '../src/engine/engine';
import { QUESTIONNAIRE } from '../src/engine/questions';
import { conversationRepository } from '../src/db/repositories/conversationRepository';
import prisma from '../src/db/prisma';
import { ConversationService } from '../src/services/conversationService';
import {
  AI_REQUEST_LIMIT,
  AI_REQUEST_WINDOW_MS,
  AIRequestQuotaRedisClient,
  AIRequestQuotaService,
  aiRequestQuotaService
} from '../src/services/aiRequestQuotaService';
import { parseDedicatedTestUrl } from './aiQuotaRedisUrl';

type QuotaState = {
  scores: Map<string, number>;
  expiresAt: number;
};

class FakeRedisServer {
  readonly sortedSets = new Map<string, QuotaState>();
  available = true;
  connectFailures = 0;
  operationFailures = 0;
  clientsCreated = 0;
  clientsDestroyed = 0;
  private readonly errorListeners: Array<(error: Error) => void> = [];

  constructor(private readonly redisNow: () => number) {}

  createClient(): AIRequestQuotaRedisClient {
    let connected = false;
    this.clientsCreated += 1;
    return {
      on: (_event, listener) => {
        this.errorListeners.push(listener);
      },
      connect: async () => {
        if (this.connectFailures > 0) {
          this.connectFailures -= 1;
          throw new Error('fake connection error with private details');
        }
        connected = true;
      },
      eval: async (_script, { keys, arguments: args }) => {
        if (!connected || !this.available) {
          throw new Error('fake operation error with private details');
        }
        if (this.operationFailures > 0) {
          this.operationFailures -= 1;
          throw new Error('fake operation error with private details');
        }

        const [key] = keys;
        const [windowValue, limitValue, member] = args;
        const now = this.redisNow();
        const window = Number(windowValue);
        let state = this.sortedSets.get(key);
        if (state && state.expiresAt <= now) {
          this.sortedSets.delete(key);
          state = undefined;
        }

        if (state) {
          for (const [entry, score] of state.scores) {
            if (score <= now - window) state.scores.delete(entry);
          }
        }
        if ((state?.scores.size ?? 0) >= Number(limitValue)) return 0;

        state ??= { scores: new Map(), expiresAt: 0 };
        state.scores.set(member, now);
        state.expiresAt = now + window;
        this.sortedSets.set(key, state);
        return 1;
      },
      destroy: () => {
        if (connected) this.clientsDestroyed += 1;
        connected = false;
      }
    };
  }

  emitConnectionError(): void {
    this.errorListeners[this.errorListeners.length - 1]?.(
      new Error('fake connection error with private details')
    );
  }

  countRequests(): number {
    return [...this.sortedSets.values()]
      .reduce((sum, state) => sum + state.scores.size, 0);
  }

  hasRawSenderId(senderId: string): boolean {
    return [...this.sortedSets.keys()].some(key => key.includes(senderId));
  }
}

const makeQuota = (server: FakeRedisServer, now: () => number) =>
  new AIRequestQuotaService({
    createRedisClient: () => server.createClient(),
    now
  });

async function assertConversationFallback(quotaAuthorization: () => Promise<boolean>): Promise<void> {
  const now = new Date();
  const conversation = {
    id: 'ai-quota-test-conversation',
    channel: 'whatsapp',
    externalUserId: 'ai-quota-test-sender',
    currentQuestionId: 'main_menu',
    data: {},
    isCompleted: false,
    createdAt: now,
    updatedAt: now,
    retentionPurgedAt: null
  };
  const transaction = {
    $executeRaw: async () => 1,
    conversation: { findUnique: async () => conversation }
  } as unknown as Prisma.TransactionClient;
  test.mock.method(PrismaClient.prototype, '$transaction', async (
    operation: (tx: Prisma.TransactionClient) => Promise<unknown>
  ) => operation(transaction));
  test.mock.method(conversationRepository, 'findByChannelAndUser', async () => conversation);
  test.mock.method(conversationRepository, 'updateState', async () => conversation);
  test.mock.method(aiRequestQuotaService, 'consume', quotaAuthorization);
  const fetchMock = test.mock.method(globalThis, 'fetch', async () =>
    makeResponse(200, providerResult)
  );

  const service = new ConversationService();
  const response = await service.handleMessage(
    'whatsapp',
    conversation.externalUserId,
    'natural language choice',
    now
  );

  assert.strictEqual(
    response,
    `Invalid option. Please reply with a valid number.\n\n${QUESTIONNAIRE.main_menu.text}`
  );
  assert.strictEqual(fetchMock.mock.callCount(), 0);
}

const options = [{ id: '1', text: 'Patent' }];
const conversationState = {
  currentQuestionId: 'main_menu',
  data: {},
  isCompleted: false
};
const providerResult = {
  candidates: [{ content: { parts: [{ text: '{"optionId":"1","confidence":0.95}' }] } }]
};
const makeResponse = (status: number, body: unknown, statusText?: string) =>
  new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status,
    statusText,
    headers: { 'Content-Type': 'application/json' }
  });

test('rejects equivalent loopback Redis endpoints using different host spellings', () => {
  for (const appHost of ['localhost', '127.0.0.1', '[::1]']) {
    assert.throws(
      () => parseDedicatedTestUrl('redis://localhost:16379/15', `redis://${appHost}:16379/1`),
      /different Redis endpoint/
    );
  }
});

test('allows a different Redis port and rejects an invalid APP_REDIS_URL', () => {
  assert.strictEqual(
    parseDedicatedTestUrl('redis://localhost:16379/15', 'redis://127.0.0.1:16380/1').port,
    '16379'
  );
  assert.throws(
    () => parseDedicatedTestUrl('redis://localhost:16379/15', 'not-a-redis-url'),
    /APP_REDIS_URL is invalid/
  );
});

const originals = {
  apiKey: env.AI_API_KEY,
  provider: env.AI_PROVIDER,
  model: env.AI_MODEL,
  timeout: env.AI_TIMEOUT_MS
};

test.beforeEach(() => {
  env.AI_API_KEY = 'unit-test-only-api-key';
  env.AI_PROVIDER = 'gemini';
  env.AI_MODEL = undefined;
  env.AI_TIMEOUT_MS = 5_000;
});

test.afterEach(() => {
  test.mock.restoreAll();
  env.AI_API_KEY = originals.apiKey;
  env.AI_PROVIDER = originals.provider;
  env.AI_MODEL = originals.model;
  env.AI_TIMEOUT_MS = originals.timeout;
});

test('allows ten provider calls and rejects the eleventh within the rolling window', async () => {
  let time = 10_000;
  const now = () => time;
  const server = new FakeRedisServer(now);
  const quota = makeQuota(server, now);

  for (let count = 0; count < AI_REQUEST_LIMIT; count += 1) {
    assert.strictEqual(await quota.consume('whatsapp', 'sender-1'), true);
  }
  assert.strictEqual(await quota.consume('whatsapp', 'sender-1'), false);
  assert.strictEqual(server.countRequests(), AI_REQUEST_LIMIT);
  assert.strictEqual(server.hasRawSenderId('sender-1'), false);

  time += AI_REQUEST_WINDOW_MS;
  assert.strictEqual(await quota.consume('whatsapp', 'sender-1'), true);
  assert.strictEqual(server.countRequests(), 1);
});

test('uses Redis server time rather than backend process time for quota decisions', async () => {
  let redisTime = 90_000;
  let backendTime = 1_000_000_000;
  const server = new FakeRedisServer(() => redisTime);
  const quota = makeQuota(server, () => backendTime);

  for (let count = 0; count < AI_REQUEST_LIMIT; count += 1) {
    assert.strictEqual(await quota.consume('whatsapp', 'clock-skew-sender'), true);
  }
  assert.strictEqual(await quota.consume('whatsapp', 'clock-skew-sender'), false);

  backendTime = Number.MAX_SAFE_INTEGER;
  assert.strictEqual(await quota.consume('whatsapp', 'clock-skew-sender'), false);
  redisTime += AI_REQUEST_WINDOW_MS;
  assert.strictEqual(await quota.consume('whatsapp', 'clock-skew-sender'), true);
});

test('atomically enforces the limit for concurrent requests', async () => {
  const now = () => 20_000;
  const server = new FakeRedisServer(now);
  const quota = makeQuota(server, now);

  const results = await Promise.all(
    Array.from({ length: 30 }, () => quota.consume('whatsapp', 'sender-2'))
  );
  assert.strictEqual(results.filter(Boolean).length, AI_REQUEST_LIMIT);
  assert.strictEqual(server.countRequests(), AI_REQUEST_LIMIT);
});

test('shares the rolling quota between separate service instances', async () => {
  const now = () => 30_000;
  const server = new FakeRedisServer(now);
  const first = makeQuota(server, now);
  const second = makeQuota(server, now);

  for (let count = 0; count < AI_REQUEST_LIMIT - 1; count += 1) {
    assert.strictEqual(await first.consume('whatsapp', 'sender-3'), true);
  }
  assert.strictEqual(await second.consume('whatsapp', 'sender-3'), true);
  assert.strictEqual(await first.consume('whatsapp', 'sender-3'), false);
});

test('allows sequential quota requests after an idle period without replacing the client', async () => {
  let time = 35_000;
  const now = () => time;
  const server = new FakeRedisServer(now);
  const quota = makeQuota(server, now);

  assert.strictEqual(await quota.consume('whatsapp', 'idle-sender'), true);
  time += 2_000;
  assert.strictEqual(await quota.consume('whatsapp', 'idle-sender'), true);
  assert.strictEqual(server.clientsCreated, 1);
  assert.strictEqual(server.clientsDestroyed, 0);
});

test('invalidates a client after operation failure and recovers after cooldown', async () => {
  let time = 37_000;
  const now = () => time;
  const server = new FakeRedisServer(now);
  server.operationFailures = 1;
  const quota = makeQuota(server, now);

  assert.strictEqual(await quota.consume('whatsapp', 'recover-operation-sender'), false);
  assert.strictEqual(server.clientsCreated, 1);
  assert.strictEqual(server.clientsDestroyed, 1);

  assert.strictEqual(await quota.consume('whatsapp', 'recover-operation-sender'), false);
  assert.strictEqual(server.clientsCreated, 1);

  time += 5_000;
  assert.strictEqual(await quota.consume('whatsapp', 'recover-operation-sender'), true);
  assert.strictEqual(server.clientsCreated, 2);
});

test('invalidates a cached client on connection error and recovers after cooldown', async () => {
  let time = 38_000;
  const now = () => time;
  const server = new FakeRedisServer(now);
  const quota = makeQuota(server, now);

  assert.strictEqual(await quota.consume('whatsapp', 'recover-event-sender'), true);
  server.emitConnectionError();
  assert.strictEqual(server.clientsDestroyed, 1);

  assert.strictEqual(await quota.consume('whatsapp', 'recover-event-sender'), false);
  assert.strictEqual(server.clientsCreated, 1);

  time += 5_000;
  assert.strictEqual(await quota.consume('whatsapp', 'recover-event-sender'), true);
  assert.strictEqual(server.clientsCreated, 2);
});

test('namespaces the same sender quota by channel', async () => {
  const now = () => 35_000;
  const server = new FakeRedisServer(now);
  const quota = makeQuota(server, now);

  for (let count = 0; count < AI_REQUEST_LIMIT; count += 1) {
    assert.strictEqual(await quota.consume('whatsapp', 'shared-sender'), true);
  }
  assert.strictEqual(await quota.consume('whatsapp', 'shared-sender'), false);
  assert.strictEqual(await quota.consume('simulator', 'shared-sender'), true);
});

test('does not call the provider after quota exhaustion', async () => {
  const now = () => 40_000;
  const server = new FakeRedisServer(now);
  const quota = makeQuota(server, now);
  const deterministicResult = processMessage(conversationState, 'natural language choice');
  for (let count = 0; count < AI_REQUEST_LIMIT; count += 1) {
    await quota.consume('whatsapp', 'sender-4');
  }
  const fetchMock = test.mock.method(globalThis, 'fetch', async () =>
    makeResponse(200, providerResult)
  );

  const result = await aiFallbackService.interpretChoice(
    'natural language choice',
    'Choose one',
    options,
    () => quota.consume('whatsapp', 'sender-4')
  );

  assert.strictEqual(result, null);
  assert.strictEqual(fetchMock.mock.callCount(), 0);
  assert.strictEqual(
    deterministicResult.response,
    `Invalid option. Please reply with a valid number.\n\n${QUESTIONNAIRE.main_menu.text}`
  );
});

test('fails closed on Redis connection and operation failures without provider calls', async () => {
  for (const failure of ['connect', 'operation'] as const) {
    const time = 50_000;
    const now = () => time;
    const server = new FakeRedisServer(now);
    if (failure === 'connect') server.connectFailures = 1;
    else server.operationFailures = 1;
    const quota = makeQuota(server, now);
    const fetchMock = test.mock.method(globalThis, 'fetch', async () =>
      makeResponse(200, providerResult)
    );
    const deterministicResult = processMessage(conversationState, 'natural language choice');

    const result = await aiFallbackService.interpretChoice(
      'natural language choice',
      'Choose one',
      options,
      () => quota.consume('whatsapp', `sender-${failure}`)
    );

    assert.strictEqual(result, null);
    assert.strictEqual(fetchMock.mock.callCount(), 0);
    assert.strictEqual(server.countRequests(), 0);
    assert.strictEqual(
      deterministicResult.response,
      `Invalid option. Please reply with a valid number.\n\n${QUESTIONNAIRE.main_menu.text}`
    );
    fetchMock.mock.restore();
  }
});

test('preserves the deterministic conversation response when quota is exhausted', async () => {
  const now = () => 55_000;
  const server = new FakeRedisServer(now);
  const quota = makeQuota(server, now);
  for (let count = 0; count < AI_REQUEST_LIMIT; count += 1) {
    await quota.consume('whatsapp', 'conversation-quota-exhausted');
  }

  await assertConversationFallback(() =>
    quota.consume('whatsapp', 'conversation-quota-exhausted')
  );
});

test('preserves the deterministic conversation response when Redis is unavailable', async () => {
  const now = () => 56_000;
  const server = new FakeRedisServer(now);
  server.operationFailures = 1;
  const quota = makeQuota(server, now);

  await assertConversationFallback(() =>
    quota.consume('whatsapp', 'conversation-redis-unavailable')
  );
});

test('provider failures do not retry except for the single bounded Gemini 503 retry', async () => {
  const now = () => 60_000;
  const server = new FakeRedisServer(now);
  const quota = makeQuota(server, now);
  const fetchMock = test.mock.method(globalThis, 'fetch', async () =>
    makeResponse(500, 'private-provider-response')
  );

  const failureResult = await aiFallbackService.interpretChoice(
    'natural language choice',
    'Choose one',
    options,
    () => quota.consume('whatsapp', 'sender-5')
  );
  assert.strictEqual(failureResult, null);
  assert.strictEqual(fetchMock.mock.callCount(), 1);
  assert.strictEqual(server.countRequests(), 1);

  fetchMock.mock.restore();
  const retryServer = new FakeRedisServer(now);
  const retryQuota = makeQuota(retryServer, now);
  let calls = 0;
  const retryFetch = test.mock.method(globalThis, 'fetch', async () => {
    calls += 1;
    return makeResponse(503, 'private-provider-response');
  });
  const retryResult = await aiFallbackService.interpretChoice(
    'natural language choice',
    'Choose one',
    options,
    () => retryQuota.consume('whatsapp', 'sender-6')
  );

  assert.strictEqual(retryResult, null);
  assert.strictEqual(retryFetch.mock.callCount(), 2);
  assert.strictEqual(retryServer.countRequests(), 2);
});

test('charges quota for each Gemini 503 retry before calling the provider', async () => {
  const now = () => 70_000;
  const server = new FakeRedisServer(now);
  const quota = makeQuota(server, now);
  let calls = 0;
  test.mock.method(globalThis, 'fetch', async () => {
    calls += 1;
    return calls === 1
      ? makeResponse(503, {})
      : makeResponse(200, providerResult);
  });

  const result = await aiFallbackService.interpretChoice(
    'natural language choice',
    'Choose one',
    options,
    () => quota.consume('whatsapp', 'sender-7')
  );

  assert.deepStrictEqual(result, { optionId: '1', confidence: 0.95 });
  assert.strictEqual(calls, 2);
  assert.strictEqual(server.countRequests(), 2);
});

test('skips the Gemini retry when the retry quota check is denied', async () => {
  const now = () => 72_000;
  const server = new FakeRedisServer(now);
  const quota = makeQuota(server, now);
  for (let count = 0; count < AI_REQUEST_LIMIT - 1; count += 1) {
    await quota.consume('whatsapp', 'sender-retry-limit');
  }
  const fetchMock = test.mock.method(globalThis, 'fetch', async () =>
    makeResponse(503, {})
  );

  const result = await aiFallbackService.interpretChoice(
    'natural language choice',
    'Choose one',
    options,
    () => quota.consume('whatsapp', 'sender-retry-limit')
  );

  assert.strictEqual(result, null);
  assert.strictEqual(fetchMock.mock.callCount(), 1);
  assert.strictEqual(server.countRequests(), AI_REQUEST_LIMIT);
});

test('checks and consumes quota for Groq requests', async () => {
  env.AI_PROVIDER = 'groq';
  const now = () => 75_000;
  const server = new FakeRedisServer(now);
  const quota = makeQuota(server, now);
  test.mock.method(globalThis, 'fetch', async () =>
    makeResponse(200, {
      choices: [{ message: { content: '{"optionId":"1","confidence":0.95}' } }]
    })
  );

  const result = await aiFallbackService.interpretChoice(
    'natural language choice',
    'Choose one',
    options,
    () => quota.consume('whatsapp', 'sender-8')
  );

  assert.deepStrictEqual(result, { optionId: '1', confidence: 0.95 });
  assert.strictEqual(server.countRequests(), 1);
});

test('does not call Groq when quota authorization is denied', async () => {
  env.AI_PROVIDER = 'groq';
  const fetchMock = test.mock.method(globalThis, 'fetch', async () =>
    makeResponse(200, {
      choices: [{ message: { content: '{"optionId":"1","confidence":0.95}' } }]
    })
  );

  const result = await aiFallbackService.interpretChoice(
    'natural language choice',
    'Choose one',
    options,
    async () => false
  );

  assert.strictEqual(result, null);
  assert.strictEqual(fetchMock.mock.callCount(), 0);
});

test('does not emit provider bodies, prompts, sender IDs, or credentials in logs', async () => {
  const now = () => 80_000;
  const server = new FakeRedisServer(now);
  const quota = makeQuota(server, now);
  const logged: string[] = [];
  test.mock.method(console, 'warn', (...args: unknown[]) => logged.push(args.join(' ')));
  test.mock.method(globalThis, 'fetch', async () =>
    makeResponse(500, 'private-response-body-marker', 'private-status-text-marker')
  );
  const senderId = 'private-sender-id-marker';
  const promptMarker = 'private-user-message-marker';

  await aiFallbackService.interpretChoice(
    promptMarker,
    'Choose one',
    options,
    () => quota.consume('whatsapp', senderId)
  );
  const failingServer = new FakeRedisServer(now);
  failingServer.operationFailures = 1;
  await makeQuota(failingServer, now).consume('whatsapp', senderId);

  const logs = logged.join('\n');
  for (const sensitive of [
    'private-response-body-marker',
    'private-status-text-marker',
    senderId,
    promptMarker,
    'unit-test-only-api-key',
    env.JWT_SECRET,
    'fake operation error with private details'
  ]) {
    assert.strictEqual(logs.includes(sensitive), false);
  }
});
