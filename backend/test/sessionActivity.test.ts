import test from 'node:test';
import assert from 'node:assert/strict';
import { Prisma, PrismaClient, SessionActivityType, SessionEndReason } from '@prisma/client';
import prisma from '../src/db/prisma';
import {
  endSession,
  listAccountSessionActivity,
  parseSessionClientDetails
} from '../src/services/sessionActivityService';

function activityTransaction(expiresAt: Date) {
  const events: Array<{ accountId: string; sessionId: string; event: SessionActivityType; occurredAt: Date }> = [];
  let revokedAt: Date | null = null;
  let endReason: SessionEndReason | null = null;
  return {
    events,
    session: () => ({ revokedAt, endReason }),
    transaction: {
      adminSession: {
        findUnique: async () => ({
          id: 'session-one',
          accountId: 'account-one',
          expiresAt,
          revokedAt
        }),
        updateMany: async ({ data }: { data: { revokedAt: Date; endReason: SessionEndReason } }) => {
          if (revokedAt) return { count: 0 };
          revokedAt = data.revokedAt;
          endReason = data.endReason;
          return { count: 1 };
        }
      },
      adminSessionActivity: {
        create: async ({ data }: { data: typeof events[number] }) => {
          events.push(data);
          return data;
        }
      }
    }
  };
}

test('parses desktop browser, operating system, and only valid request IPs', () => {
  const result = parseSessionClientDetails(
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
    '203.0.113.8'
  );
  assert.equal(result.browser, 'Chrome');
  assert.match(result.browserVersion ?? '', /^130/);
  assert.match(result.operatingSystem ?? '', /Windows/);
  assert.equal(result.deviceType, 'desktop');
  assert.equal(result.clientIp, '203.0.113.8');
  assert.equal(parseSessionClientDetails(undefined, 'not-an-ip').clientIp, null);
});

test('identifies mobile User-Agent data without persisting the raw header', () => {
  const userAgent = 'Mozilla/5.0 (Linux; Android 10; SM-G973F) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36';
  const result = parseSessionClientDetails(userAgent, '2001:db8::5');
  assert.equal(result.deviceType, 'mobile');
  assert.equal(result.clientIp, '2001:db8::5');
  assert.ok(result.operatingSystem?.includes('Android'));
  assert.equal('userAgent' in result, false);
});

test('handles missing and malformed User-Agent values without throwing or retaining the header', () => {
  for (const userAgent of [undefined, '', '\u0000\u00ff'.repeat(2048)]) {
    const result = parseSessionClientDetails(userAgent, '203.0.113.8');
    assert.equal(result.clientIp, '203.0.113.8');
    assert.equal(result.deviceType, 'unknown');
    assert.equal(result.browser, null);
    assert.equal(result.browserVersion, null);
    assert.equal(result.operatingSystem, null);
    assert.equal('userAgent' in result, false);
  }
});

test('records only one terminal event and associates expiry with the session', async () => {
  const now = new Date('2026-10-29T12:00:00.000Z');
  const expiresAt = new Date('2026-10-29T11:00:00.000Z');
  const fixture = activityTransaction(expiresAt);
  const transaction = fixture.transaction as unknown as Prisma.TransactionClient;

  assert.equal(await endSession(transaction, 'session-one', SessionEndReason.LOGOUT, now), true);
  assert.equal(await endSession(transaction, 'session-one', SessionEndReason.REPLACED, now), false);
  assert.deepStrictEqual(fixture.session().endReason, SessionEndReason.EXPIRED);
  assert.equal(fixture.events.length, 1);
  assert.deepStrictEqual(fixture.events[0], {
    accountId: 'account-one',
    sessionId: 'session-one',
    event: SessionActivityType.EXPIRED,
    occurredAt: expiresAt
  });
});

test('account activity returns only exact-account sessions and maps recorded events', async (t) => {
  const accountDelegate = prisma.adminAccount;
  const sessionDelegate = prisma.adminSession;
  const originalAccountFindUnique = accountDelegate.findUnique;
  const originalCount = sessionDelegate.count;
  const originalFindMany = sessionDelegate.findMany;
  const account = { id: 'account-one', username: 'client.one', role: 'CLIENT', enabled: true };
  const now = new Date('2026-10-29T11:00:00.000Z');
  const sessions = [{
    id: 'session-one',
    accountId: 'account-one',
    createdAt: new Date('2026-10-29T10:00:00.000Z'),
    expiresAt: new Date('2026-10-29T12:00:00.000Z'),
    revokedAt: now,
    endReason: SessionEndReason.LOGOUT,
    browser: 'Chrome',
    browserVersion: '130',
    operatingSystem: 'Windows 10',
    deviceType: 'desktop',
    clientIp: '203.0.113.8',
    activities: [
      { id: 'login-event', event: SessionActivityType.LOGIN, occurredAt: new Date('2026-10-29T10:00:00.000Z'), accountId: 'account-one' },
      { id: 'logout-event', event: SessionActivityType.LOGOUT, occurredAt: now, accountId: 'account-one' },
      { id: 'cross-linked-event', event: SessionActivityType.PASSWORD_RESET, occurredAt: now, accountId: 'account-two' }
    ]
  }, {
    id: 'session-two',
    accountId: 'account-two',
    createdAt: new Date('2026-10-29T10:30:00.000Z'),
    expiresAt: new Date('2026-10-29T12:30:00.000Z'),
    revokedAt: now,
    endReason: SessionEndReason.PASSWORD_RESET,
    browser: 'Firefox',
    browserVersion: '132',
    operatingSystem: 'Linux',
    deviceType: 'desktop',
    clientIp: '203.0.113.9',
    activities: [
      { id: 'foreign-login-event', event: SessionActivityType.LOGIN, occurredAt: new Date('2026-10-29T10:30:00.000Z'), accountId: 'account-two' },
      { id: 'cross-linked-target-event', event: SessionActivityType.LOGOUT, occurredAt: now, accountId: 'account-one' }
    ]
  }];
  const countFilters: Prisma.AdminSessionWhereInput[] = [];
  const sessionFilters: Prisma.AdminSessionWhereInput[] = [];
  let activityFilter: unknown;
  accountDelegate.findUnique = (async () => account) as unknown as typeof accountDelegate.findUnique;
  sessionDelegate.count = (async ({ where }: { where: Prisma.AdminSessionWhereInput }) => {
    countFilters.push(where);
    return sessions.filter(session => session.accountId === where.accountId).length;
  }) as unknown as typeof sessionDelegate.count;
  sessionDelegate.findMany = (async (args: {
    where: Prisma.AdminSessionWhereInput;
    include: { activities: { where: { accountId: string } } };
  }) => {
    sessionFilters.push(args.where);
    activityFilter = args.include.activities.where;
    return sessions
      .filter(session => session.accountId === args.where.accountId)
      .map(session => ({
        ...session,
        activities: session.activities.filter(activity => activity.accountId === args.include.activities.where.accountId)
      }));
  }) as unknown as typeof sessionDelegate.findMany;
  t.after(() => {
    accountDelegate.findUnique = originalAccountFindUnique;
    sessionDelegate.count = originalCount;
    sessionDelegate.findMany = originalFindMany;
  });
  t.mock.method(PrismaClient.prototype, '$transaction', async (
    operation: ((transaction: unknown) => Promise<unknown>) | unknown[],
    _options?: unknown
  ) => typeof operation === 'function' ? operation({}) : Promise.all(operation as Promise<unknown>[]));

  const result = await listAccountSessionActivity('account-one', { page: 1, limit: 25 });
  assert.equal(countFilters[0].accountId, 'account-one');
  assert.equal(sessionFilters[0].accountId, 'account-one');
  assert.deepStrictEqual(activityFilter, { accountId: 'account-one' });
  assert.equal(result?.account.username, 'client.one');
  assert.equal(result?.items.length, 1);
  assert.equal(result?.items[0].endReason, SessionEndReason.LOGOUT);
  assert.equal(result?.items[0].endAt?.toISOString(), now.toISOString());
  assert.equal(result?.items[0].endAtType, 'recorded');
  assert.deepStrictEqual(result?.items[0].events.map(event => event.id), ['login-event', 'logout-event']);
  assert.equal(result?.items.some(session => session.id === 'session-two'), false);
  assert.equal(result?.items[0].events.some(event =>
    event.id === 'cross-linked-event' || event.id === 'cross-linked-target-event' || event.id === 'foreign-login-event'
  ), false);
  assert.deepStrictEqual(result?.items[0].events.map(event => event.event), [
    SessionActivityType.LOGIN,
    SessionActivityType.LOGOUT
  ]);
});

test('account activity returns an empty page for an existing account with no session history', async (t) => {
  const accountDelegate = prisma.adminAccount;
  const sessionDelegate = prisma.adminSession;
  const originalAccountFindUnique = accountDelegate.findUnique;
  const originalCount = sessionDelegate.count;
  const originalFindMany = sessionDelegate.findMany;
  accountDelegate.findUnique = (async () => ({
    id: 'account-empty',
    username: 'new.client',
    role: 'CLIENT',
    enabled: true
  })) as unknown as typeof accountDelegate.findUnique;
  sessionDelegate.count = (async () => 0) as typeof sessionDelegate.count;
  sessionDelegate.findMany = (async () => []) as unknown as typeof sessionDelegate.findMany;
  t.after(() => {
    accountDelegate.findUnique = originalAccountFindUnique;
    sessionDelegate.count = originalCount;
    sessionDelegate.findMany = originalFindMany;
  });
  t.mock.method(PrismaClient.prototype, '$transaction', async (
    operation: ((transaction: unknown) => Promise<unknown>) | unknown[],
    _options?: unknown
  ) => typeof operation === 'function' ? operation({}) : Promise.all(operation as Promise<unknown>[]));

  const result = await listAccountSessionActivity('account-empty', { page: 1, limit: 25 });
  assert.deepStrictEqual(result?.items, []);
  assert.equal(result?.total, 0);
});

test('account activity marks an unrecorded expiry deadline separately from a recorded end', async (t) => {
  const accountDelegate = prisma.adminAccount;
  const sessionDelegate = prisma.adminSession;
  const originalAccountFindUnique = accountDelegate.findUnique;
  const originalCount = sessionDelegate.count;
  const originalFindMany = sessionDelegate.findMany;
  const expiresAt = new Date(Date.now() - 60_000);
  accountDelegate.findUnique = (async () => ({
    id: 'account-expired',
    username: 'expired.client',
    role: 'CLIENT',
    enabled: true
  })) as unknown as typeof accountDelegate.findUnique;
  sessionDelegate.count = (async () => 1) as unknown as typeof sessionDelegate.count;
  sessionDelegate.findMany = (async () => [{
    id: 'session-expired',
    createdAt: new Date(expiresAt.getTime() - 60_000),
    expiresAt,
    revokedAt: null,
    endReason: null,
    browser: null,
    browserVersion: null,
    operatingSystem: null,
    deviceType: 'unknown',
    clientIp: null,
    activities: [{
      id: 'expired-login',
      event: SessionActivityType.LOGIN,
      occurredAt: new Date(expiresAt.getTime() - 60_000)
    }]
  }]) as unknown as typeof sessionDelegate.findMany;
  t.after(() => {
    accountDelegate.findUnique = originalAccountFindUnique;
    sessionDelegate.count = originalCount;
    sessionDelegate.findMany = originalFindMany;
  });
  t.mock.method(PrismaClient.prototype, '$transaction', async (
    operation: ((transaction: unknown) => Promise<unknown>) | unknown[],
    _options?: unknown
  ) => typeof operation === 'function' ? operation({}) : Promise.all(operation as Promise<unknown>[]));

  const result = await listAccountSessionActivity('account-expired', { page: 1, limit: 25 });
  assert.equal(result?.items[0].status, 'expired');
  assert.equal(result?.items[0].endAt?.toISOString(), expiresAt.toISOString());
  assert.equal(result?.items[0].endAtType, 'expiry_deadline');
  assert.deepStrictEqual(result?.items[0].events.map(event => event.event), [SessionActivityType.LOGIN]);
});
