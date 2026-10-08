import type { FastifyBaseLogger } from 'fastify';
import prisma from '../db/prisma';
import { whatsappInboundMessageRepository } from '../db/repositories/whatsappInboundMessageRepository';
import type { ClaimedWhatsappInboundMessage } from '../db/repositories/whatsappInboundMessageRepository';
import { whatsappOutboundMessageRepository } from '../db/repositories/whatsappOutboundMessageRepository';
import { conversationService } from './conversationService';
import { whatsappDeliveryService } from './whatsappDeliveryService';
import type { WhatsAppProvider } from '../whatsapp/providers/types';
import { env } from '../config/env';

const POLL_INTERVAL_MS = 5_000;

export class WhatsappInboundProcessingService {
  private timer: NodeJS.Timeout | undefined;
  private provider: WhatsAppProvider | undefined;
  private logger: FastifyBaseLogger | undefined;
  private running: Promise<void> | undefined;
  private wakeRequested = false;
  private stopping = false;

  start(provider: WhatsAppProvider, logger: FastifyBaseLogger): void {
    this.provider = provider;
    this.logger = logger;
    this.stopping = false;
    if (!this.timer) {
      this.timer = setInterval(() => {
        void this.wake().catch(error => this.logWorkerFailure(error));
      }, POLL_INTERVAL_MS);
      this.timer.unref();
    }
    void this.wake().catch(error => this.logWorkerFailure(error));
  }

  async stop(): Promise<void> {
    this.stopping = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
    await this.running;
    this.provider = undefined;
  }

  wake(): Promise<void> {
    if (!this.provider || this.stopping) return Promise.resolve();
    this.wakeRequested = true;
    if (!this.running) {
      this.running = this.drain().finally(() => {
        this.running = undefined;
      });
    }
    return this.running;
  }

  private async drain(): Promise<void> {
    while (this.wakeRequested && !this.stopping) {
      this.wakeRequested = false;
      while (!this.stopping) {
        const { message, exhaustedMessageIds } =
          await whatsappInboundMessageRepository.claimNext();
        for (const messageId of exhaustedMessageIds) {
          this.logger?.error(
            { messageId, attempts: 5 },
            'WhatsApp inbound event moved to FAILED after lease expiry'
          );
        }
        if (!message) break;
        await this.processClaim(message);
      }
    }
  }

  async processClaim(message: ClaimedWhatsappInboundMessage): Promise<void> {
    let notifications: any[] = [];
    let completed = false;
    try {
      await prisma.$transaction(async tx => {
        const rows = await tx.$queryRaw<Array<{ status: string; attempts: number }>>`
          SELECT "status", "attempts"
          FROM "processed_whatsapp_messages"
          WHERE "message_id" = ${message.messageId}
          FOR UPDATE
        `;
        const current = rows[0];
        if (
          !current ||
          current.status !== 'PROCESSING' ||
          current.attempts !== message.attempts
        ) {
          return;
        }

        if (message.event.type === 'text') {
          notifications = await conversationService.handleRecordedTextInTransaction(
            tx,
            message.waId,
            message.messageId,
            message.event.text
          );
        } else if (message.event.type === 'unsupported') {
          await whatsappOutboundMessageRepository.create({
            inboundMessageId: message.messageId,
            waId: message.waId,
            text: env.WHATSAPP_REPLY_UNSUPPORTED
          }, tx);
        } else {
          throw new Error('Unsupported durable WhatsApp inbox event');
        }

        const completionUpdate = await tx.processedWhatsappMessage.updateMany({
          where: {
            messageId: message.messageId,
            status: 'PROCESSING',
            attempts: message.attempts
          },
          data: { status: 'COMPLETED', leaseExpiresAt: null, lastError: null }
        });
        if (completionUpdate.count !== 1) {
          throw new Error('WhatsApp inbound claim was superseded before completion');
        }
        completed = true;
      });
    } catch (error) {
      let outcome: 'retry' | 'failed' | 'stale';
      try {
        outcome = await whatsappInboundMessageRepository.releaseForRetry(
          message.messageId,
          message.attempts,
          this.errorSummary(error)
        );
      } catch (releaseError) {
        this.logger?.error(
          { messageId: message.messageId, attempts: message.attempts },
          'Could not update failed WhatsApp inbound claim; lease recovery will retry it'
        );
        this.logWorkerFailure(releaseError);
        return;
      }
      if (outcome === 'failed') {
        this.logger?.error(
          { messageId: message.messageId, attempts: message.attempts },
          'WhatsApp inbound event moved to FAILED after repeated processing failures'
        );
      } else if (outcome === 'retry') {
        this.logger?.warn(
          { messageId: message.messageId, attempts: message.attempts },
          'WhatsApp inbound processing failed and was scheduled for retry'
        );
      }
      return;
    }

    if (!completed) return;
    conversationService.notifyNewLeads(notifications);
    try {
      await whatsappDeliveryService.deliverByInboundMessageId(
        message.messageId,
        this.provider
      );
    } catch (error) {
      this.logger?.error(
        { messageId: message.messageId, error: this.errorSummary(error) },
        'WhatsApp outbound dispatch failed after inbound processing'
      );
    }
  }

  private errorSummary(error: unknown): string {
    return error instanceof Error ? error.name.slice(0, 80) : 'UnknownError';
  }

  private logWorkerFailure(error: unknown): void {
    this.logger?.error(
      { err: this.errorSummary(error) },
      'WhatsApp inbound worker failed'
    );
  }
}

export const whatsappInboundProcessingService = new WhatsappInboundProcessingService();
