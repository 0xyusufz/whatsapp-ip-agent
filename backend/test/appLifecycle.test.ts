import './testDatabaseGuard';
import { after, before, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { PrismaClient } from '@prisma/client';
import { buildApp } from '../src/app';
import { env } from '../src/config/env';
import { whatsappDeliveryService } from '../src/services/whatsappDeliveryService';
import { whatsappInboundProcessingService } from '../src/services/whatsappInboundProcessingService';

const originalEnv = { ...env };

before(() => {
  env.WHATSAPP_PHONE_NUMBER_ID = 'lifecycle-phone-id';
  env.WHATSAPP_ACCESS_TOKEN = 'lifecycle-access-token';
  env.WHATSAPP_VERIFY_TOKEN = 'lifecycle-verify-token';
  env.META_APP_SECRET = 'lifecycle-app-secret';
});

after(() => {
  Object.assign(env, originalEnv);
  mock.restoreAll();
});

test('starts and stops the inbound processor with the active WhatsApp lifecycle', async () => {
  const calls: string[] = [];
  let deliveryProvider: unknown;
  let inboundProvider: unknown;
  let inboundLogger: unknown;

  mock.method(whatsappDeliveryService, 'start', (provider) => {
    deliveryProvider = provider;
    calls.push('delivery-start');
  });
  mock.method(whatsappInboundProcessingService, 'start', (provider, logger) => {
    inboundProvider = provider;
    inboundLogger = logger;
    calls.push('inbound-start');
  });
  mock.method(whatsappInboundProcessingService, 'stop', async () => {
    calls.push('inbound-stop');
  });
  mock.method(whatsappDeliveryService, 'stop', async () => {
    calls.push('delivery-stop');
  });
  mock.method(PrismaClient.prototype, '$disconnect', async () => {
    calls.push('prisma-disconnect');
  });

  const app = buildApp();
  await app.ready();

  assert.deepStrictEqual(calls, ['delivery-start', 'inbound-start']);
  assert.strictEqual(inboundProvider, deliveryProvider);
  assert.strictEqual(inboundLogger, app.log);

  await app.close();
  assert.deepStrictEqual(calls, [
    'delivery-start',
    'inbound-start',
    'inbound-stop',
    'delivery-stop',
    'prisma-disconnect'
  ]);
});
