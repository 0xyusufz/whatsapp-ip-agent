import { FastifyInstance, FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import { env, isWhatsappProviderConfigured } from '../config/env';
import { WebhookPayload } from '../whatsapp/types';
import { createWhatsAppProvider } from '../whatsapp/providers';
import prisma from '../db/prisma';
import { whatsappInboundMessageRepository } from '../db/repositories/whatsappInboundMessageRepository';
import type { WhatsappInboundMessageInput } from '../db/repositories/whatsappInboundMessageRepository';
import type { NormalizedProviderEvent, WhatsAppProvider } from '../whatsapp/providers/types';
import { whatsappInboundProcessingService } from '../services/whatsappInboundProcessingService';

const WHATSAPP_WEBHOOK_BODY_LIMIT = 1024 * 1024;
const pendingWebhookProcessing = new Set<Promise<void>>();
let webhookProcessingObserver: ((processing: Promise<void>) => void) | undefined;

function hasActionableMetaMessageWithoutSender(payload: unknown): boolean {
  if (!payload || typeof payload !== 'object' || !('entry' in payload) || !Array.isArray(payload.entry)) {
    return false;
  }

  for (const entry of payload.entry) {
    if (!entry || typeof entry !== 'object' || !('changes' in entry) || !Array.isArray(entry.changes)) {
      continue;
    }
    for (const change of entry.changes) {
      if (
        !change ||
        typeof change !== 'object' ||
        !('field' in change) ||
        change.field !== 'messages' ||
        !('value' in change) ||
        !change.value ||
        typeof change.value !== 'object'
      ) {
        continue;
      }

      const value = change.value;
      if (
        ('statuses' in value && Array.isArray(value.statuses) && value.statuses.length > 0) ||
        !('messages' in value) ||
        !Array.isArray(value.messages)
      ) {
        continue;
      }

      const hasActionableMessage = value.messages.some((message: unknown) => {
        if (!message || typeof message !== 'object' || !('type' in message)) return false;
        if (message.type === 'reaction') return false;
        if (message.type === 'text') {
          return 'text' in message &&
            !!message.text &&
            typeof message.text === 'object' &&
            'body' in message.text &&
            !!message.text.body;
        }
        return true;
      });
      if (!hasActionableMessage) continue;

      const contact = 'contacts' in value && Array.isArray(value.contacts)
        ? value.contacts[0]
        : undefined;
      if (
        !contact ||
        typeof contact !== 'object' ||
        !('wa_id' in contact) ||
        typeof contact.wa_id !== 'string' ||
        !contact.wa_id.trim()
      ) {
        return true;
      }
    }
  }

  return false;
}

export async function waitForWebhookProcessing(): Promise<void> {
  while (pendingWebhookProcessing.size > 0) {
    await Promise.allSettled([...pendingWebhookProcessing]);
  }
}

export function setWebhookProcessingObserver(
  observer: ((processing: Promise<void>) => void) | undefined
): () => void {
  webhookProcessingObserver = observer;
  return () => {
    if (webhookProcessingObserver === observer) {
      webhookProcessingObserver = undefined;
    }
  };
}

export const whatsappRoutes: FastifyPluginAsync = async (server) => {
  const metaProvider = createWhatsAppProvider('meta');
  const evolutionProvider = createWhatsAppProvider('evolution');

  // Add a route-scoped content type parser for application/json that parses as buffer
  // This ensures we get the raw Buffer for signature verification before any JSON parsing.
  server.addContentTypeParser(
    'application/json',
    { parseAs: 'buffer' },
    (_req: FastifyRequest, body: Buffer, done: (err: Error | null, body?: any) => void) => {
      // Pass the raw Buffer through directly as request.body
      done(null, body);
    }
  );

  if (isWhatsappProviderConfigured('meta')) {
    server.get('/webhook/whatsapp', async (request, reply) => {
    const query = request.query as any;
    
    if (metaProvider.verifyInboundChallenge(
      query['hub.mode'],
      query['hub.verify_token']
    )) {
      // Return the challenge plain text with HTTP 200
      return reply.status(200).send(query['hub.challenge']);
    }
    
    // Invalid verification
    return reply.status(403).send();
    });

    server.post('/webhook/whatsapp', {
      bodyLimit: WHATSAPP_WEBHOOK_BODY_LIMIT
    }, async (request, reply) => {
    const rawBody = request.body as Buffer;
    const signature = request.headers['x-hub-signature-256'] as string;

    if (!env.META_APP_SECRET) {
      server.log.error('META_APP_SECRET is not configured');
      return reply.status(500).send();
    }

    if (!metaProvider.verifyInboundSignature(rawBody, signature)) {
      server.log.warn('Invalid or missing WhatsApp webhook signature');
      return reply.status(401).send();
    }

    let payload: WebhookPayload;
    try {
      payload = JSON.parse(rawBody.toString('utf-8'));
    } catch (err) {
      server.log.error('Malformed JSON in WhatsApp webhook payload');
      return reply.status(400).send();
    }

    if (hasActionableMetaMessageWithoutSender(payload)) {
      server.log.warn('Actionable WhatsApp event has an invalid sender ID');
      return reply.status(400).send();
    }

    return receiveWebhook(server, reply, metaProvider, payload);
    });
  }

  if (isWhatsappProviderConfigured('evolution')) {
    server.post('/webhook/evolution', {
      bodyLimit: WHATSAPP_WEBHOOK_BODY_LIMIT
    }, async (request, reply) => {
      const secret = request.headers['x-evolution-webhook-secret'] as string | undefined;
      if (!evolutionProvider.verifyWebhookSecret(secret)) {
        server.log.warn('Invalid or missing Evolution webhook authentication');
        return reply.status(401).send();
      }

      const rawBody = request.body as Buffer;
      let payload: unknown;
      try {
        payload = JSON.parse(rawBody.toString('utf-8'));
      } catch (_err) {
        return reply.status(400).send();
      }

      return receiveWebhook(server, reply, evolutionProvider, payload);
    });
  }

  async function receiveWebhook(
    server: FastifyInstance,
    reply: FastifyReply,
    inboundProvider: WhatsAppProvider,
    payload: WebhookPayload | unknown
  ) {
    let events: NormalizedProviderEvent[];
    try {
      events = inboundProvider.parseInbound(payload);
    } catch (error) {
      server.log.error(
        { err: error instanceof Error ? error.name : 'UnknownError' },
        'Could not parse authenticated WhatsApp webhook payload'
      );
      return reply.status(400).send();
    }

    server.log.info(
      {
        provider: inboundProvider.name,
        eventCount: events.length,
        eventTypes: [...new Set(events.map(event => event.type))]
      },
      'Parsed WhatsApp webhook events'
    );

    const actionable: WhatsappInboundMessageInput[] = [];
    for (const event of events) {
      if (event.type === 'text' || event.type === 'unsupported') {
        if (
          typeof event.messageId !== 'string' ||
          !event.messageId.trim() ||
          typeof event.waId !== 'string' ||
          !event.waId.trim()
        ) {
          server.log.warn(
            { provider: inboundProvider.name },
            'Actionable WhatsApp event has an invalid message ID or sender'
          );
          return reply.status(400).send();
        }
        actionable.push({
          messageId: event.messageId,
          waId: event.waId,
          event: event.type === 'text'
            ? { type: 'text', text: event.text }
            : { type: 'unsupported' }
        });
      }
    }

    try {
      await prisma.$transaction(tx => whatsappInboundMessageRepository.enqueue(actionable, tx));
    } catch (error) {
      server.log.error(
        { err: error instanceof Error ? error.name : 'UnknownError' },
        'Could not durably record WhatsApp webhook events'
      );
      return reply.status(503).send({ error: 'Unable to record webhook events' });
    }

    reply.status(200).send();
    if (actionable.length > 0) {
      const processing = whatsappInboundProcessingService.wake();
      pendingWebhookProcessing.add(processing);
      webhookProcessingObserver?.(processing);
      void processing
        .catch(error => {
          server.log.error(
            { err: error instanceof Error ? error.name : 'UnknownError' },
            'Error processing durable WhatsApp inbox'
          );
        })
        .finally(() => pendingWebhookProcessing.delete(processing));
    }
    return reply;
  }
};
