import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildLoginActivityQuery,
  getSessionEndTimeLabel,
  listAccountLoginActivity,
  listLoginActivity
} from './sessionActivity';

test('login activity query includes only selected filters and pagination', () => {
  assert.equal(
    buildLoginActivityQuery({
      username: ' client.one ',
      dateFrom: '2026-10-01',
      dateTo: '2026-10-31',
      status: 'replaced',
      page: 2,
      limit: 25
    }),
    'username=client.one&dateFrom=2026-10-01&dateTo=2026-10-31&status=replaced&page=2&limit=25'
  );
  assert.equal(buildLoginActivityQuery({ username: '  ' }), '');
});

test('login activity helper validates its response and requests without caching', async (t) => {
  let calledUrl = '';
  let calledInit: RequestInit | undefined;
  t.mock.method(globalThis, 'fetch', async (
    input: Parameters<typeof fetch>[0],
    init?: Parameters<typeof fetch>[1]
  ) => {
    calledUrl = String(input);
    calledInit = init;
    return new Response(JSON.stringify({ items: [], page: 1, limit: 50, total: 0 }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    });
  });

  const response = await listLoginActivity({ status: 'active' });
  assert.deepStrictEqual(response, { items: [], page: 1, limit: 50, total: 0 });
  assert.equal(calledUrl, '/api/admin/login-activity?status=active');
  assert.equal(calledInit?.cache, 'no-store');
  assert.equal(calledInit?.credentials, 'include');
});

test('login activity helper rejects malformed responses', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => new Response(
    JSON.stringify({ items: [{ id: 'one' }], page: 1, limit: 50, total: 1 }),
    { status: 200, headers: { 'Content-Type': 'application/json' } }
  ));
  await assert.rejects(listLoginActivity());
});

test('account activity requests exact account history with filters and accepts empty history', async (t) => {
  let calledUrl = '';
  t.mock.method(globalThis, 'fetch', async (input: Parameters<typeof fetch>[0]) => {
    calledUrl = String(input);
    return new Response(JSON.stringify({
      account: { id: 'account/one', username: 'client.one', role: 'CLIENT', enabled: true },
      items: [],
      page: 1,
      limit: 25,
      total: 0
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  });

  const result = await listAccountLoginActivity('account/one', {
    dateFrom: '2026-10-01',
    status: 'active',
    page: 1,
    limit: 25
  });
  assert.equal(calledUrl, '/api/admin/accounts/account%2Fone/login-activity?dateFrom=2026-10-01&status=active&page=1&limit=25');
  assert.equal(result.account.username, 'client.one');
  assert.deepStrictEqual(result.items, []);
  assert.equal(result.total, 0);
});

test('account activity validates event and session metadata shapes', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify({
    account: { id: 'account-1', username: 'client.one', role: 'CLIENT', enabled: true },
    items: [{
      id: 'session-1',
      status: 'logged_out',
      loginAt: '2026-10-01T10:00:00.000Z',
      endAt: '2026-10-01T11:00:00.000Z',
      endAtType: 'recorded',
      endReason: 'LOGOUT',
      browser: 'Chrome',
      browserVersion: '130',
      operatingSystem: 'Windows 10',
      deviceType: 'desktop',
      clientIp: '203.0.113.8',
      events: [{ id: 'event-1', event: 'LOGOUT', occurredAt: '2026-10-01T11:00:00.000Z' }]
    }],
    page: 1,
    limit: 25,
    total: 1
  }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
  const result = await listAccountLoginActivity('account-1');
  assert.equal(result.items[0].events[0].event, 'LOGOUT');
  assert.equal(result.items[0].endReason, 'LOGOUT');
  assert.equal(getSessionEndTimeLabel(result.items[0].endAtType), 'Recorded end time');
});

test('session end-time labels distinguish recorded ends from inferred expiry deadlines', () => {
  assert.equal(getSessionEndTimeLabel('recorded'), 'Recorded end time');
  assert.equal(getSessionEndTimeLabel('expiry_deadline'), 'Scheduled expiry deadline');
  assert.equal(getSessionEndTimeLabel(null), 'End time');
});

test('account activity rejects malformed event records', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify({
    account: { id: 'account-1', username: 'client.one', role: 'CLIENT', enabled: true },
    items: [{
      id: 'session-1',
      status: 'active',
      loginAt: '2026-10-01T10:00:00.000Z',
      endAt: null,
      endAtType: null,
      endReason: null,
      browser: null,
      browserVersion: null,
      operatingSystem: null,
      deviceType: 'unknown',
      clientIp: null,
      events: [{ id: 'event-1', event: 'SYNTHETIC', occurredAt: '2026-10-01T10:00:00.000Z' }]
    }],
    page: 1,
    limit: 25,
    total: 1
  }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
  await assert.rejects(listAccountLoginActivity('account-1'), /Invalid account login activity event/);
});
