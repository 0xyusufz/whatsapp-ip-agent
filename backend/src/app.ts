import Fastify, { FastifyInstance } from 'fastify';
import healthRoutes from './routes/health';
import prisma from './db/prisma';

import cors from '@fastify/cors';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import adminRoutes from './routes/admin';
import { whatsappRoutes } from './routes/whatsapp';
import { env, isWhatsappConfigured } from './config/env';
import { createWhatsAppProvider } from './whatsapp/providers';
import { whatsappDeliveryService } from './services/whatsappDeliveryService';
import { whatsappInboundProcessingService } from './services/whatsappInboundProcessingService';

export function buildApp(): FastifyInstance {
  const app = Fastify({
    logger: true,
    trustProxy: env.TRUSTED_PROXY_IP ?? false,
    ajv: {
      customOptions: {
        removeAdditional: false
      }
    }
  });
  app.decorateRequest('authAccount', null);

  app.register(cors, {
    origin: process.env.CORS_ORIGIN || 'http://localhost:3001',
    credentials: true,
  });

  app.register(cookie);
  app.register(rateLimit, { global: false });

  app.register(healthRoutes);
  app.register(adminRoutes);

  if (isWhatsappConfigured()) {
    app.register(whatsappRoutes);
    app.addHook('onReady', async () => {
      const provider = createWhatsAppProvider();
      whatsappDeliveryService.start(provider);
      whatsappInboundProcessingService.start(provider, app.log);
    });
    app.log.info('WhatsApp integration enabled');
  } else {
    app.log.warn('WhatsApp integration disabled: missing env vars');
  }

  app.addHook('onClose', async () => {
    await whatsappInboundProcessingService.stop();
    await whatsappDeliveryService.stop();
    await prisma.$disconnect();
  });

  return app;
}
