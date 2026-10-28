import test from 'node:test';
import assert from 'node:assert/strict';
import { ApiError, fetchApi } from './api';

test('preserves invalid-login status without redirecting away from the login form', async (t) => {
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  let redirected = false;
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { location: { replace: () => { redirected = true; } } }
  });
  t.after(() => {
    if (originalWindow) {
      Object.defineProperty(globalThis, 'window', originalWindow);
    } else {
      Reflect.deleteProperty(globalThis, 'window');
    }
  });
  t.mock.method(globalThis, 'fetch', async () => new Response(
    JSON.stringify({ error: 'Invalid credentials' }),
    { status: 401, headers: { 'Content-Type': 'application/json' } }
  ));

  await assert.rejects(
    fetchApi('/admin/login', { method: 'POST', body: '{}' }),
    error => error instanceof ApiError && error.status === 401
  );
  assert.strictEqual(redirected, false);
});

test('preserves rate-limit status and does not retry the request', async (t) => {
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => new Response(
    JSON.stringify({ statusCode: 429, message: 'Too many login attempts' }),
    { status: 429, headers: { 'Content-Type': 'application/json' } }
  ));

  await assert.rejects(
    fetchApi('/admin/login', { method: 'POST', body: '{}' }),
    error => error instanceof ApiError &&
      error.status === 429 &&
      error.message === 'Too many login attempts'
  );
  assert.strictEqual(fetchMock.mock.callCount(), 1);
});
