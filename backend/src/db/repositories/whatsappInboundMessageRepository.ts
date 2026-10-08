import prisma from '../prisma';
import { Prisma, PrismaClient } from '@prisma/client';

type DatabaseClient = PrismaClient | Prisma.TransactionClient;

export type WhatsappInboundEvent =
  | { type: 'text'; text: string }
  | { type: 'unsupported' };

export interface WhatsappInboundMessageInput {
  messageId: string;
  waId: string;
  event: WhatsappInboundEvent;
}

export interface ClaimedWhatsappInboundMessage {
  messageId: string;
  waId: string;
  event: WhatsappInboundEvent;
  attempts: number;
  leaseExpiresAt: Date;
}

const MAX_ATTEMPTS = 5;
const LEASE_MS = 2 * 60_000;
const RETRY_DELAYS_MS = [10_000, 30_000, 60_000, 5 * 60_000];

export class WhatsappInboundMessageRepository {
  async enqueue(
    messages: WhatsappInboundMessageInput[],
    db: DatabaseClient = prisma
  ): Promise<void> {
    if (messages.length === 0) return;

    await db.processedWhatsappMessage.createMany({
      data: messages.map(message => ({
        ...message,
        status: 'PENDING',
        attempts: 0,
        nextAttemptAt: new Date(0)
      })),
      skipDuplicates: true
    });
  }

  async claimNext(): Promise<{
    message: ClaimedWhatsappInboundMessage | null;
    exhaustedMessageIds: string[];
  }> {
    return prisma.$transaction(async tx => {
      const exhausted = await tx.$queryRaw<Array<{ messageId: string }>>`
        UPDATE "processed_whatsapp_messages"
        SET "status" = 'FAILED',
            "lease_expires_at" = NULL,
            "last_error" = COALESCE("last_error", 'Maximum processing attempts exceeded')
        WHERE "status" = 'PROCESSING'
          AND "lease_expires_at" <= CURRENT_TIMESTAMP
          AND "attempts" >= ${MAX_ATTEMPTS}
        RETURNING "message_id" AS "messageId"
      `;

      const claimed = await tx.$queryRaw<ClaimedWhatsappInboundMessage[]>`
        WITH candidate AS (
          SELECT "message_id"
          FROM "processed_whatsapp_messages"
          WHERE (
            ("status" = 'PENDING' AND "next_attempt_at" <= CURRENT_TIMESTAMP)
            OR ("status" = 'PROCESSING' AND "lease_expires_at" <= CURRENT_TIMESTAMP)
          )
            AND "attempts" < ${MAX_ATTEMPTS}
            AND "event" IS NOT NULL
          ORDER BY "next_attempt_at", "processed_at", "message_id"
          FOR UPDATE SKIP LOCKED
          LIMIT 1
        )
        UPDATE "processed_whatsapp_messages" AS inbox
        SET "status" = 'PROCESSING',
            "attempts" = inbox."attempts" + 1,
            "lease_expires_at" = CURRENT_TIMESTAMP + (${LEASE_MS} * INTERVAL '1 millisecond'),
            "last_error" = NULL
        FROM candidate
        WHERE inbox."message_id" = candidate."message_id"
        RETURNING
          inbox."message_id" AS "messageId",
          inbox."wa_id" AS "waId",
          inbox."event" AS "event",
          inbox."attempts" AS "attempts",
          inbox."lease_expires_at" AS "leaseExpiresAt"
      `;

      return {
        message: claimed[0] || null,
        exhaustedMessageIds: exhausted.map(row => row.messageId)
      };
    });
  }

  async releaseForRetry(
    messageId: string,
    attempts: number,
    error: string
  ): Promise<'retry' | 'failed' | 'stale'> {
    if (attempts >= MAX_ATTEMPTS) {
      const result = await prisma.processedWhatsappMessage.updateMany({
        where: { messageId, status: 'PROCESSING', attempts },
        data: {
          status: 'FAILED',
          leaseExpiresAt: null,
          lastError: error
        }
      });
      return result.count === 1 ? 'failed' : 'stale';
    }

    const delayMs = RETRY_DELAYS_MS[attempts - 1] ?? RETRY_DELAYS_MS.at(-1)!;
    const result = await prisma.processedWhatsappMessage.updateMany({
      where: { messageId, status: 'PROCESSING', attempts },
      data: {
        status: 'PENDING',
        nextAttemptAt: new Date(Date.now() + delayMs),
        leaseExpiresAt: null,
        lastError: error
      }
    });
    return result.count === 1 ? 'retry' : 'stale';
  }
}

export const whatsappInboundMessageRepository = new WhatsappInboundMessageRepository();
