import './testDatabaseGuard';
import { test, describe, before, after, beforeEach, afterEach, mock } from 'node:test';
import * as assert from 'node:assert';
import prisma from '../src/db/prisma';
import { conversationService } from '../src/services/conversationService';
import { leadRepository } from '../src/db/repositories/leadRepository';
import { WhatsappDeliveryService } from '../src/services/whatsappDeliveryService';
import { whatsappOutboundMessageRepository } from '../src/db/repositories/whatsappOutboundMessageRepository';
import type { WhatsAppProvider } from '../src/whatsapp/providers/types';

const provider = (sendTextMessage: WhatsAppProvider['sendTextMessage']): WhatsAppProvider => ({
  name: 'meta',
  verifyInboundChallenge: () => false,
  verifyInboundSignature: () => false,
  verifyWebhookSecret: () => false,
  parseInbound: () => [],
  sendTextMessage
});

describe('WhatsApp outbound delivery', { concurrency: 1 }, () => {
  let whatsappDeliveryService: WhatsappDeliveryService;

  before(async () => {
    await prisma.whatsappOutboundMessage.deleteMany({});
    await prisma.processedWhatsappMessage.deleteMany({});
    await prisma.lead.deleteMany({});
    await prisma.conversation.deleteMany({});
  });

  beforeEach(async () => {
    whatsappDeliveryService = new WhatsappDeliveryService();
    await prisma.whatsappOutboundMessage.deleteMany({});
    await prisma.processedWhatsappMessage.deleteMany({});
    await prisma.lead.deleteMany({});
    await prisma.conversation.deleteMany({});
  });

  afterEach(async () => {
    await whatsappDeliveryService.stop();
    mock.restoreAll();
  });

  after(async () => {
    await prisma.$disconnect();
  });

  test('successful processing creates exactly one pending outbound record', async () => {
    await conversationService.handleMessage('whatsapp', 'outbox-user-1', 'hello', new Date(), 'outbox-in-1');

    const records = await prisma.whatsappOutboundMessage.findMany({
      where: { inboundMessageId: 'outbox-in-1' }
    });
    assert.strictEqual(records.length, 1);
    assert.strictEqual(records[0].status, 'pending');
    assert.ok(records[0].text.includes('Welcome to GenioBrain IP Solution!'));
  });

  test('conversation failure rolls back inbound deduplication and outbound record', async () => {
    const conversation = await prisma.conversation.create({
      data: {
        channel: 'whatsapp',
        externalUserId: 'outbox-failure-user',
        currentQuestionId: 'shared_comm',
        data: {
          flowType: 'patent',
          shared_name: 'Test',
          shared_org: 'Org',
          shared_email: 'test@example.com',
          shared_mobile: '123',
          shared_city: 'City'
        },
        isCompleted: false
      }
    });
    mock.method(leadRepository, 'createFromConversation', async () => {
      throw new Error('temporary lead failure');
    });

    await assert.rejects(
      conversationService.handleMessage(
        'whatsapp',
        conversation.externalUserId,
        '1',
        new Date(),
        'outbox-failure-in'
      ),
      /temporary lead failure/
    );
    assert.strictEqual(await prisma.processedWhatsappMessage.count({
      where: { messageId: 'outbox-failure-in' }
    }), 0);
    assert.strictEqual(await prisma.whatsappOutboundMessage.count({
      where: { inboundMessageId: 'outbox-failure-in' }
    }), 0);
  });

  test('successful provider send marks sent and duplicate delivery does not resend', async () => {
    await conversationService.handleMessage('whatsapp', 'outbox-user-2', 'hello', new Date(), 'outbox-in-2');
    let calls = 0;
    whatsappDeliveryService.start(provider(async () => {
      calls++;
      return { outcome: 'accepted' };
    }));

    await whatsappDeliveryService.deliverByInboundMessageId('outbox-in-2');
    await whatsappDeliveryService.deliverByInboundMessageId('outbox-in-2');

    const record = await prisma.whatsappOutboundMessage.findUnique({
      where: { inboundMessageId: 'outbox-in-2' }
    });
    assert.strictEqual(record?.status, 'sent');
    assert.strictEqual(calls, 1);
  });

  test('immediately-created outbound messages are eligible for claim', async () => {
    await whatsappOutboundMessageRepository.create({
      inboundMessageId: 'outbox-immediate-claim',
      waId: 'outbox-user-immediate',
      text: 'send now'
    });

    const claimed = await whatsappOutboundMessageRepository.claim('outbox-immediate-claim');

    assert.strictEqual(claimed?.status, 'sending');
    assert.strictEqual(claimed?.attempts, 1);
  });

  test('future outbound messages are not claimed early', async () => {
    await prisma.whatsappOutboundMessage.create({
      data: {
        inboundMessageId: 'outbox-future-claim',
        waId: 'outbox-user-future',
        text: 'send later',
        status: 'pending',
        nextAttemptAt: new Date(Date.now() + 60_000)
      }
    });

    const claimed = await whatsappOutboundMessageRepository.claim('outbox-future-claim');

    assert.strictEqual(claimed, null);
  });

  test('unknown outcomes are terminal and require operator reconciliation', async () => {
    await conversationService.handleMessage('whatsapp', 'outbox-user-3', 'hello', new Date(), 'outbox-in-3');
    let calls = 0;
    whatsappDeliveryService.start(provider(async () => {
      calls += 1;
      return { outcome: 'unknown', error: 'timeout' };
    }));

    await whatsappDeliveryService.deliverByInboundMessageId('outbox-in-3');
    await whatsappDeliveryService.deliverByInboundMessageId('outbox-in-3');
    const record = await prisma.whatsappOutboundMessage.findUnique({
      where: { inboundMessageId: 'outbox-in-3' }
    });
    assert.strictEqual(record?.status, 'failed');
    assert.strictEqual(record?.attempts, 1);
    assert.match(record?.lastError || '', /outcome unknown.*operator reconciliation required/i);
    assert.strictEqual(calls, 1);
  });

  test('explicit retryable provider failures are scheduled for retry', async () => {
    await conversationService.handleMessage('whatsapp', 'outbox-user-3b', 'hello', new Date(), 'outbox-in-3b');
    whatsappDeliveryService.start(provider(async () => ({
      outcome: 'failed',
      retryable: true,
      error: 'provider unavailable'
    })));

    await whatsappDeliveryService.deliverByInboundMessageId('outbox-in-3b');
    const record = await prisma.whatsappOutboundMessage.findUnique({
      where: { inboundMessageId: 'outbox-in-3b' }
    });
    assert.strictEqual(record?.status, 'retryable');
    assert.strictEqual(record?.lastError, 'provider unavailable');
  });

  test('retry delays follow the 1, 2, 4, and 8 second schedule', async () => {
    for (const [attempts, delayMs] of [[1, 1_000], [2, 2_000], [3, 4_000], [4, 8_000]]) {
      const inboundMessageId = `outbox-retry-delay-${attempts}`;
      const message = await prisma.whatsappOutboundMessage.create({
        data: {
          inboundMessageId,
          waId: 'retry-delay-user',
          text: 'retry me',
          status: 'sending',
          attempts
        }
      });
      const before = Date.now();

      await whatsappOutboundMessageRepository.markRetryable(message.id, 'temporary failure', attempts);

      const record = await prisma.whatsappOutboundMessage.findUnique({ where: { id: message.id } });
      const nextAttemptAt = record?.nextAttemptAt?.getTime();
      assert.strictEqual(record?.status, 'retryable');
      assert.ok(typeof nextAttemptAt === 'number');
      assert.ok(nextAttemptAt >= before + delayMs - 100);
      assert.ok(nextAttemptAt <= Date.now() + delayMs + 100);
    }
  });

  test('retryable failure on attempt five is terminal', async () => {
    await prisma.whatsappOutboundMessage.create({
      data: {
        inboundMessageId: 'outbox-attempt-limit',
        waId: 'attempt-limit-user',
        text: 'retry me',
        status: 'retryable',
        attempts: 4,
        nextAttemptAt: new Date(0)
      }
    });
    let calls = 0;
    whatsappDeliveryService.start(provider(async () => {
      calls += 1;
      return { outcome: 'failed', retryable: true, error: 'temporary provider failure' };
    }));

    await whatsappDeliveryService.deliverByInboundMessageId('outbox-attempt-limit');
    await whatsappDeliveryService.deliverByInboundMessageId('outbox-attempt-limit');

    const record = await prisma.whatsappOutboundMessage.findUnique({
      where: { inboundMessageId: 'outbox-attempt-limit' }
    });
    assert.strictEqual(record?.status, 'failed');
    assert.strictEqual(record?.attempts, 5);
    assert.match(record?.lastError || '', /maximum outbound attempts \(5\) exceeded/i);
    assert.strictEqual(calls, 1);
  });

  test('exhausted pending records are terminal and cannot be claimed', async () => {
    await prisma.whatsappOutboundMessage.create({
      data: {
        inboundMessageId: 'outbox-exhausted-pending',
        waId: 'exhausted-user',
        text: 'do not send',
        status: 'pending',
        attempts: 5
      }
    });

    const claimed = await whatsappOutboundMessageRepository.claim('outbox-exhausted-pending');
    const record = await prisma.whatsappOutboundMessage.findUnique({
      where: { inboundMessageId: 'outbox-exhausted-pending' }
    });
    assert.strictEqual(claimed, null);
    assert.strictEqual(record?.status, 'failed');
    assert.match(record?.lastError || '', /maximum outbound attempts \(5\) exceeded/i);
  });

  test('stale sending lease is reclaimed', async () => {
    await prisma.whatsappOutboundMessage.create({
      data: {
        inboundMessageId: 'outbox-stale-in',
        waId: 'stale-user',
        text: 'retry me',
        status: 'sending',
        attempts: 1,
        sendingAt: new Date(Date.now() - 120_000)
      }
    });
    let calls = 0;
    whatsappDeliveryService.start(provider(async () => {
      calls++;
      return { outcome: 'accepted' };
    }));

    await whatsappDeliveryService.deliverByInboundMessageId('outbox-stale-in');
    const record = await prisma.whatsappOutboundMessage.findUnique({
      where: { inboundMessageId: 'outbox-stale-in' }
    });
    assert.strictEqual(record?.status, 'sent');
    assert.strictEqual(record?.attempts, 2);
    assert.strictEqual(calls, 1);
  });

  test('expired sending lease at the attempt limit is terminal and not resent', async () => {
    await prisma.whatsappOutboundMessage.create({
      data: {
        inboundMessageId: 'outbox-stale-exhausted',
        waId: 'stale-exhausted-user',
        text: 'do not resend',
        status: 'sending',
        attempts: 5,
        sendingAt: new Date(Date.now() - 120_000)
      }
    });
    let calls = 0;
    whatsappDeliveryService.start(provider(async () => {
      calls += 1;
      return { outcome: 'accepted' };
    }));

    await whatsappDeliveryService.deliverByInboundMessageId('outbox-stale-exhausted');
    const record = await prisma.whatsappOutboundMessage.findUnique({
      where: { inboundMessageId: 'outbox-stale-exhausted' }
    });
    assert.strictEqual(record?.status, 'failed');
    assert.strictEqual(record?.attempts, 5);
    assert.match(record?.lastError || '', /maximum outbound attempts \(5\) exceeded/i);
    assert.strictEqual(calls, 0);
  });

  test('concurrent duplicate inbound deliveries create one record and one claim', async () => {
    await Promise.all([
      conversationService.handleMessage('whatsapp', 'outbox-user-4', 'hello', new Date(), 'outbox-in-4'),
      conversationService.handleMessage('whatsapp', 'outbox-user-4', 'hello', new Date(), 'outbox-in-4')
    ]);
    assert.strictEqual(await prisma.whatsappOutboundMessage.count({
      where: { inboundMessageId: 'outbox-in-4' }
    }), 1);

    let calls = 0;
    whatsappDeliveryService.start(provider(async () => {
      calls++;
      await new Promise(resolve => setTimeout(resolve, 20));
      return { outcome: 'accepted' };
    }));
    await Promise.all([
      whatsappDeliveryService.deliverByInboundMessageId('outbox-in-4'),
      whatsappDeliveryService.deliverByInboundMessageId('outbox-in-4')
    ]);
    assert.strictEqual(calls, 1);
  });

  test('dispatches independent outbound records concurrently', async () => {
    await conversationService.handleMessage('whatsapp', 'outbox-user-5', 'hello', new Date(), 'outbox-in-5');
    await conversationService.handleMessage('whatsapp', 'outbox-user-6', 'hello', new Date(), 'outbox-in-6');

    let activeCalls = 0;
    let maximumActiveCalls = 0;
    whatsappDeliveryService.start(provider(async () => {
      activeCalls += 1;
      maximumActiveCalls = Math.max(maximumActiveCalls, activeCalls);
      await new Promise(resolve => setTimeout(resolve, 20));
      activeCalls -= 1;
      return { outcome: 'accepted' };
    }));

    await Promise.all([
      whatsappDeliveryService.deliverByInboundMessageId('outbox-in-5'),
      whatsappDeliveryService.deliverByInboundMessageId('outbox-in-6')
    ]);

    assert.strictEqual(maximumActiveCalls, 2);
    const records = await prisma.whatsappOutboundMessage.findMany({
      where: { inboundMessageId: { in: ['outbox-in-5', 'outbox-in-6'] } }
    });
    assert.deepStrictEqual(records.map(record => record.status).sort(), ['sent', 'sent']);
  });

  test('delivers an independent row while another send is active', async () => {
    await conversationService.handleMessage('whatsapp', 'outbox-user-7', 'hello', new Date(), 'outbox-in-7');
    await conversationService.handleMessage('whatsapp', 'outbox-user-8', 'hello', new Date(), 'outbox-in-8');

    let firstStartedResolve!: () => void;
    const firstStarted = new Promise<void>(resolve => {
      firstStartedResolve = resolve;
    });
    let releaseFirstSend!: () => void;
    const firstSend = new Promise<void>(resolve => {
      releaseFirstSend = resolve;
    });
    let calls = 0;
    whatsappDeliveryService.start(provider(async (waId) => {
      calls += 1;
      if (waId === 'outbox-user-7') {
        firstStartedResolve();
        await firstSend;
      }
      return { outcome: 'accepted' };
    }));

    const firstDelivery = whatsappDeliveryService.deliverByInboundMessageId('outbox-in-7');
    await firstStarted;
    await whatsappDeliveryService.deliverByInboundMessageId('outbox-in-8');
    assert.strictEqual(calls, 2);

    releaseFirstSend();
    await firstDelivery;
  });

  test('shutdown waits for an active send and its final status update', async () => {
    await conversationService.handleMessage('whatsapp', 'outbox-user-9', 'hello', new Date(), 'outbox-in-9');

    let releaseSend!: () => void;
    const sendStarted = new Promise<void>(resolve => {
      releaseSend = resolve;
    });
    let sendStartedObserved!: () => void;
    const started = new Promise<void>(resolve => {
      sendStartedObserved = resolve;
    });
    whatsappDeliveryService.start(provider(async () => {
      sendStartedObserved();
      await sendStarted;
      return { outcome: 'accepted' };
    }));

    const delivery = whatsappDeliveryService.deliverByInboundMessageId('outbox-in-9');
    await started;
    let stopped = false;
    const stopping = whatsappDeliveryService.stop().then(() => {
      stopped = true;
    });
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.strictEqual(stopped, false);

    releaseSend();
    await Promise.all([delivery, stopping]);
    const record = await prisma.whatsappOutboundMessage.findUnique({
      where: { inboundMessageId: 'outbox-in-9' }
    });
    assert.strictEqual(record?.status, 'sent');
  });
});
