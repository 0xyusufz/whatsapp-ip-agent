import { afterEach, beforeEach, describe, mock, test } from 'node:test';
import * as assert from 'node:assert/strict';
import { env } from '../src/config/env';
import { N8nNotifier } from '../src/services/n8nNotifier';

describe('N8nNotifier', () => {
  const notifier = new N8nNotifier();
  let originalEnv: typeof env;

  beforeEach(() => {
    originalEnv = { ...env };
  });

  afterEach(() => {
    Object.assign(env, originalEnv);
    mock.restoreAll();
  });

  test('skips network requests when the webhook URL is missing or empty', async () => {
    const fetchMock = mock.method(globalThis, 'fetch', async () => {
      throw new Error('Unexpected network request');
    });

    for (const webhookUrl of [undefined, '', '   ']) {
      env.N8N_WEBHOOK_URL = webhookUrl;
      await assert.doesNotReject(notifier.notifyNewLead({ id: 'lead-1' }));
    }

    assert.strictEqual(fetchMock.mock.callCount(), 0);
  });

  test('sends the notification with the configured webhook and optional secret', async () => {
    env.N8N_WEBHOOK_URL = ' https://n8n.example.test/webhook/new-lead ';
    env.N8N_WEBHOOK_SECRET = undefined;
    const fetchMock = mock.method(globalThis, 'fetch', async () => ({
      ok: true,
      status: 200,
      statusText: 'OK'
    }));

    await notifier.notifyNewLead({
      id: 'lead-1',
      conversationId: 'conversation-1',
      name: 'Test',
      createdAt: new Date('2026-10-19T00:00:00.000Z')
    });

    assert.strictEqual(fetchMock.mock.callCount(), 1);
    const [url, options] = fetchMock.mock.calls[0].arguments;
    assert.strictEqual(url, 'https://n8n.example.test/webhook/new-lead');
    assert.strictEqual(options?.method, 'POST');
    assert.strictEqual(options?.headers && (options.headers as Record<string, string>)['X-Webhook-Secret'], undefined);
    assert.strictEqual(JSON.parse(options?.body as string).event, 'lead.created');
  });

  test('does not throw when the configured webhook request fails', async () => {
    env.N8N_WEBHOOK_URL = 'https://n8n.example.test/webhook/new-lead';
    mock.method(console, 'warn', () => {});
    mock.method(globalThis, 'fetch', async () => {
      throw new Error('Connection failed');
    });

    await assert.doesNotReject(notifier.notifyNewLead({ id: 'lead-1' }));
  });

  test('does not throw when the configured webhook returns an HTTP error', async () => {
    env.N8N_WEBHOOK_URL = 'https://n8n.example.test/webhook/new-lead';
    mock.method(console, 'warn', () => {});
    mock.method(globalThis, 'fetch', async () => ({
      ok: false,
      status: 503,
      statusText: 'Unavailable'
    }));

    await assert.doesNotReject(notifier.notifyNewLead({ id: 'lead-1' }));
  });
});
