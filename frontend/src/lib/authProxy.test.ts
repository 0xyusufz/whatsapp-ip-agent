import assert from 'node:assert/strict';
import test from 'node:test';
import { buildApiProxyHeaders } from './apiProxy';
import { hasValidAdminSession } from './serverAuth';
import { classifyAdminSessionResponse } from './sessionStatus';

test('development API proxy forwards the browser Origin with its session cookie', () => {
  const headers = buildApiProxyHeaders(
    new Headers({
      origin: 'http://localhost:3000',
      cookie: 'auth_token=opaque-test-token',
      'content-type': 'application/json'
    }),
    Buffer.from('{}')
  );

  assert.strictEqual(headers.origin, 'http://localhost:3000');
  assert.strictEqual(headers.cookie, 'auth_token=opaque-test-token');
  assert.strictEqual(headers['content-type'], 'application/json');
  assert.strictEqual(headers.host, 'localhost');
  assert.strictEqual(headers['content-length'], 2);
});

test('server session check sends the HttpOnly cookie only to the configured backend', async () => {
  let requestedUrl: URL | undefined;
  let requestInit: RequestInit | undefined;
  const fetchMock: typeof fetch = async (input, init) => {
    requestedUrl = new URL(input.toString());
    requestInit = init;
    return new Response(JSON.stringify({ authenticated: true }), { status: 200 });
  };

  const status = await hasValidAdminSession(
    'opaque-test-token',
    'http://backend:3000',
    fetchMock
  );

  assert.strictEqual(status, 'authenticated');
  assert.strictEqual(requestedUrl?.href, 'http://backend:3000/admin/session');
  assert.strictEqual(requestInit?.method, 'GET');
  assert.strictEqual(new Headers(requestInit?.headers).get('cookie'), 'auth_token=opaque-test-token');
  assert.strictEqual(requestInit?.cache, 'no-store');
});

test('server session check separates an invalid session from missing configuration', async () => {
  let requests = 0;
  const fetchMock: typeof fetch = async () => {
    requests += 1;
    return new Response(null, { status: 401 });
  };

  assert.strictEqual(await hasValidAdminSession(undefined, 'http://backend:3000', fetchMock), 'unauthenticated');
  assert.strictEqual(requests, 0);
  assert.strictEqual(await hasValidAdminSession('expired-token', 'http://backend:3000', fetchMock), 'unauthenticated');
  assert.strictEqual(requests, 1);
  assert.strictEqual(await hasValidAdminSession('valid-token', undefined, fetchMock), 'unavailable');
  assert.strictEqual(requests, 1);
});

test('server session check reports backend failures as unavailable', async () => {
  const fetchMock: typeof fetch = async () => {
    throw new Error('backend unavailable');
  };
  assert.strictEqual(
    await hasValidAdminSession('opaque-test-token', 'http://backend:3000', fetchMock),
    'unavailable'
  );

  const serverErrorFetch: typeof fetch = async () => new Response(null, { status: 503 });
  assert.strictEqual(
    await hasValidAdminSession('opaque-test-token', 'http://backend:3000', serverErrorFetch),
    'unavailable'
  );
});

test('session response classification distinguishes invalid credentials from infrastructure errors', () => {
  assert.strictEqual(classifyAdminSessionResponse(200), 'authenticated');
  assert.strictEqual(classifyAdminSessionResponse(401), 'unauthenticated');
  assert.strictEqual(classifyAdminSessionResponse(403), 'unavailable');
  assert.strictEqual(classifyAdminSessionResponse(503), 'unavailable');
});
