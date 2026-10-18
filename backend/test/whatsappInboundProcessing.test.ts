import './testDatabaseGuard';
import { after, afterEach, beforeEach, describe, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import prisma from '../src/db/prisma';
import {
  whatsappInboundMessageRepository
} from '../src/db/repositories/whatsappInboundMessageRepository';
import { conversationService } from '../src/services/conversationService';
import { WhatsappInboundProcessingService } from '../src/services/whatsappInboundProcessingService';
import type { ClaimedWhatsappInboundMessage } from '../src/db/repositories/whatsappInboundMessageRepository';
import type { WhatsAppProvider } from '../src/whatsapp/providers/types';

if (!process.env.DATABASE_URL?.includes('_test')) {
  console.error('Refusing to run tests: DATABASE_URL does not point to a test database');
  process.exit(1);
}

const logger = Fastify({ logger: true }).log;
const provider: WhatsAppProvider = {
  name: 'meta',
  verifyInboundChallenge: () => false,
  verifyInboundSignature: () => false,
  verifyWebhookSecret: () => false,
  parseInbound: () => [],
  sendTextMessage: async () => ({ outcome: 'accepted' })
};

describe('durable WhatsApp inbound processing', { concurrency: 1 }, () => {
  let workers: WhatsappInboundProcessingService[] = [];

  const createWorker = () => {
    const worker = new WhatsappInboundProcessingService();
    workers.push(worker);
    worker.start(provider, logger);
    return worker;
  };

  const enqueueText = async (messageId: string, waId = `${messageId}-user`) => {
    await whatsappInboundMessageRepository.enqueue([{
      messageId,
      waId,
      event: { type: 'text', text: 'hello' }
    }]);
  };

  beforeEach(async () => {
    await prisma.lead.deleteMany({});
    await prisma.conversation.deleteMany({});
    await prisma.whatsappOutboundMessage.deleteMany({});
    await prisma.processedWhatsappMessage.deleteMany({});
  });

  afterEach(async () => {
    await Promise.all(workers.map(worker => worker.stop()));
    workers = [];
    mock.restoreAll();
  });

  after(async () => {
    await prisma.$disconnect();
  });

  test('commits conversation, inbox completion, and outbound delivery', async () => {
    await enqueueText('inbound-success');
    const worker = createWorker();
    await worker.wake();

    const inbox = await prisma.processedWhatsappMessage.findUniqueOrThrow({
      where: { messageId: 'inbound-success' }
    });
    const conversation = await prisma.conversation.findUniqueOrThrow({
      where: {
        channel_externalUserId: {
          channel: 'whatsapp',
          externalUserId: 'inbound-success-user'
        }
      }
    });
    const outbound = await prisma.whatsappOutboundMessage.findUniqueOrThrow({
      where: { inboundMessageId: 'inbound-success' }
    });

    assert.strictEqual(inbox.status, 'COMPLETED');
    assert.strictEqual(inbox.attempts, 1);
    assert.strictEqual(conversation.currentQuestionId, 'main_menu');
    assert.strictEqual(outbound.status, 'sent');
  });

  test('processing failure rolls back effects and retry completes the same inbox row', async () => {
    await enqueueText('inbound-retry');
    let calls = 0;
    mock.method(conversationService as any, 'handleMessageInTransaction', async () => {
      calls += 1;
      if (calls === 1) throw new Error('transient processing failure');
      return { response: 'recovered response', notifications: [] };
    });
    const worker = createWorker();

    await worker.wake();
    let inbox = await prisma.processedWhatsappMessage.findUniqueOrThrow({
      where: { messageId: 'inbound-retry' }
    });
    assert.strictEqual(inbox.status, 'PENDING');
    assert.strictEqual(inbox.attempts, 1);
    assert.strictEqual(await prisma.whatsappOutboundMessage.count(), 0);

    await prisma.processedWhatsappMessage.update({
      where: { messageId: 'inbound-retry' },
      data: { nextAttemptAt: new Date(0) }
    });
    await worker.wake();

    inbox = await prisma.processedWhatsappMessage.findUniqueOrThrow({
      where: { messageId: 'inbound-retry' }
    });
    assert.strictEqual(inbox.status, 'COMPLETED');
    assert.strictEqual(inbox.attempts, 2);
    assert.strictEqual(calls, 2);
    assert.strictEqual(
      (await prisma.whatsappOutboundMessage.findUniqueOrThrow({
        where: { inboundMessageId: 'inbound-retry' }
      })).status,
      'sent'
    );
  });

  test('expired processing lease is reclaimed and processed', async () => {
    await enqueueText('inbound-expired-lease');
    await prisma.processedWhatsappMessage.update({
      where: { messageId: 'inbound-expired-lease' },
      data: {
        status: 'PROCESSING',
        attempts: 1,
        leaseExpiresAt: new Date(Date.now() - 1_000)
      }
    });
    const worker = createWorker();
    await worker.wake();

    const inbox = await prisma.processedWhatsappMessage.findUniqueOrThrow({
      where: { messageId: 'inbound-expired-lease' }
    });
    assert.strictEqual(inbox.status, 'COMPLETED');
    assert.strictEqual(inbox.attempts, 2);
  });

  test('a stale worker generation cannot commit after lease reclamation', async () => {
    await enqueueText('inbound-fencing');
    const firstClaim = await whatsappInboundMessageRepository.claimNext();
    assert.ok(firstClaim.message);
    await prisma.processedWhatsappMessage.update({
      where: { messageId: 'inbound-fencing' },
      data: { leaseExpiresAt: new Date(Date.now() - 1_000) }
    });
    const secondClaim = await whatsappInboundMessageRepository.claimNext();
    assert.ok(secondClaim.message);
    assert.strictEqual(secondClaim.message?.attempts, 2);

    const worker = createWorker();
    await worker.processClaim(firstClaim.message as ClaimedWhatsappInboundMessage);
    let inbox = await prisma.processedWhatsappMessage.findUniqueOrThrow({
      where: { messageId: 'inbound-fencing' }
    });
    assert.strictEqual(inbox.status, 'PROCESSING');
    assert.strictEqual(inbox.attempts, 2);
    assert.strictEqual(await prisma.whatsappOutboundMessage.count(), 0);

    await worker.processClaim(secondClaim.message as ClaimedWhatsappInboundMessage);
    inbox = await prisma.processedWhatsappMessage.findUniqueOrThrow({
      where: { messageId: 'inbound-fencing' }
    });
    assert.strictEqual(inbox.status, 'COMPLETED');
    assert.strictEqual(inbox.attempts, 2);
  });

  test('a new worker recovers a claimed event after process restart', async () => {
    await enqueueText('inbound-restart');
    const abandonedClaim = await whatsappInboundMessageRepository.claimNext();
    assert.ok(abandonedClaim.message);
    await prisma.processedWhatsappMessage.update({
      where: { messageId: 'inbound-restart' },
      data: { leaseExpiresAt: new Date(Date.now() - 1_000) }
    });

    const restartedWorker = createWorker();
    await restartedWorker.wake();
    const inbox = await prisma.processedWhatsappMessage.findUniqueOrThrow({
      where: { messageId: 'inbound-restart' }
    });
    assert.strictEqual(inbox.status, 'COMPLETED');
    assert.strictEqual(inbox.attempts, 2);
  });

  test('repeated processing failures move the event to FAILED without retrying', async () => {
    await enqueueText('inbound-failed');
    await prisma.processedWhatsappMessage.update({
      where: { messageId: 'inbound-failed' },
      data: { status: 'PROCESSING', attempts: 5, leaseExpiresAt: new Date(Date.now() - 1_000) }
    });
    const worker = createWorker();
    await worker.wake();

    const inbox = await prisma.processedWhatsappMessage.findUniqueOrThrow({
      where: { messageId: 'inbound-failed' }
    });
    assert.strictEqual(inbox.status, 'FAILED');
    assert.strictEqual(inbox.attempts, 5);
    assert.strictEqual(inbox.leaseExpiresAt, null);
  });

  test('concurrent duplicate deliveries create one conversation and one outbox record', async () => {
    const input = {
      messageId: 'inbound-concurrent-duplicate',
      waId: 'inbound-concurrent-user',
      event: { type: 'text' as const, text: 'hello' }
    };
    await Promise.all([
      whatsappInboundMessageRepository.enqueue([input]),
      whatsappInboundMessageRepository.enqueue([input])
    ]);

    const firstWorker = createWorker();
    const secondWorker = createWorker();
    await Promise.all([firstWorker.wake(), secondWorker.wake()]);

    assert.strictEqual(await prisma.processedWhatsappMessage.count({
      where: { messageId: input.messageId }
    }), 1);
    assert.strictEqual(await prisma.conversation.count({
      where: { channel: 'whatsapp', externalUserId: input.waId }
    }), 1);
    assert.strictEqual(await prisma.whatsappOutboundMessage.count({
      where: { inboundMessageId: input.messageId }
    }), 1);
    assert.strictEqual((await prisma.processedWhatsappMessage.findUniqueOrThrow({
      where: { messageId: input.messageId }
    })).status, 'COMPLETED');
  });

  test('unsupported media uses the existing reply outbox without a conversation', async () => {
    await whatsappInboundMessageRepository.enqueue([{
      messageId: 'inbound-unsupported',
      waId: 'unsupported-user',
      event: { type: 'unsupported' }
    }]);
    const worker = createWorker();
    await worker.wake();

    assert.strictEqual(await prisma.conversation.count(), 0);
    const outbound = await prisma.whatsappOutboundMessage.findUniqueOrThrow({
      where: { inboundMessageId: 'inbound-unsupported' }
    });
    assert.strictEqual(outbound.status, 'sent');
    assert.ok(outbound.text.length > 0);
    assert.strictEqual((await prisma.processedWhatsappMessage.findUniqueOrThrow({
      where: { messageId: 'inbound-unsupported' }
    })).status, 'COMPLETED');
  });
});
