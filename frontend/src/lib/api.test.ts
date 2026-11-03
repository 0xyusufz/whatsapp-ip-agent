import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ApiError,
  checkAdminSession,
  fetchApi,
  fetchAuthenticatedSession
} from './api';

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

test('authenticated session helper returns validated identity and role without caching', async (t) => {
  const fetchMock = t.mock.method(globalThis, 'fetch', async (
    input: Parameters<typeof fetch>[0],
    init?: Parameters<typeof fetch>[1]
  ) => {
    assert.match(String(input), /\/admin\/session$/);
    assert.strictEqual(init?.credentials, 'include');
    assert.strictEqual(init?.cache, 'no-store');
    return new Response(JSON.stringify({
      authenticated: true,
      account: { id: 'account-1', username: 'admin.user', role: 'ADMIN' }
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  });

  assert.deepStrictEqual(await fetchAuthenticatedSession(), {
    status: 'authenticated',
    account: { id: 'account-1', username: 'admin.user', role: 'ADMIN' }
  });
  assert.strictEqual(fetchMock.mock.callCount(), 1);
});

test('authenticated session helper rejects malformed identities and safely handles response failures', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify({
    authenticated: true,
    account: { id: 'account-1', username: 'client.user', role: 'SUPERADMIN' }
  }), { status: 200 }));
  assert.deepStrictEqual(await fetchAuthenticatedSession(), { status: 'unavailable' });

  t.mock.method(globalThis, 'fetch', async () => new Response('', { status: 401 }));
  assert.deepStrictEqual(await fetchAuthenticatedSession(), { status: 'unauthenticated' });

  t.mock.method(globalThis, 'fetch', async () => { throw new Error('network failure'); });
  assert.deepStrictEqual(await fetchAuthenticatedSession(), { status: 'unavailable' });
});

test('checkAdminSession keeps its status-based behavior unchanged', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => new Response('', { status: 200 }));
  assert.strictEqual(await checkAdminSession(), 'authenticated');

  t.mock.method(globalThis, 'fetch', async () => { throw new Error('network failure'); });
  assert.strictEqual(await checkAdminSession(), 'unavailable');
});
