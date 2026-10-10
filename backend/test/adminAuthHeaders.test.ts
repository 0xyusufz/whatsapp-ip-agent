import assert from 'node:assert/strict';
import test from 'node:test';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import adminRoutes from '../src/routes/admin';

test('admin API responses are not cacheable and protected routes reject missing sessions', async () => {
  const app = Fastify();
  await app.register(cookie);
  await app.register(adminRoutes);

  try {
    const response = await app.inject({
      method: 'GET',
      url: '/admin/session'
    });

    assert.strictEqual(response.statusCode, 401);
    assert.strictEqual(response.headers['cache-control'], 'private, no-store, max-age=0');
    assert.strictEqual(response.headers.pragma, 'no-cache');
  } finally {
    await app.close();
  }
});
