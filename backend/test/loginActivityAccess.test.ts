import test from 'node:test';
import assert from 'node:assert/strict';
import { AccountRole, PrismaClient, SessionActivityType } from '@prisma/client';
import { buildApp } from '../src/app';
import prisma from '../src/db/prisma';
import { env } from '../src/config/env';
import { authService } from '../src/services/authService';
import { loginRateLimitService } from '../src/services/loginRateLimitService';

test('login captures the forwarded IP only from the configured trusted proxy', async (t) => {
  const previousTrustedProxy = env.TRUSTED_PROXY_IP;
  let capturedIp: string | null | undefined;
  const account = {
    id: 'proxy-test-account',
    username: 'proxy-test',
    role: AccountRole.ADMIN
  };
  t.mock.method(authService, 'validateLogin', async () => ({
    account,
    passwordHash: 'test-password-hash'
  }));
  t.mock.method(authService, 'createSession', async (
    _accountId: string,
    _passwordHash: string,
    details: Parameters<typeof authService.createSession>[2]
  ) => {
    capturedIp = details?.clientIp;
    return 'test-session-token';
  });
  t.mock.method(loginRateLimitService, 'admitAttempt', async () => 'proxy-login-reservation');
  t.mock.method(loginRateLimitService, 'finalizeAttempt', async () => undefined);

  const login = async (trustedProxy: string) => {
    env.TRUSTED_PROXY_IP = trustedProxy;
    const app = buildApp();
    try {
      const response = await app.inject({
        method: 'POST',
        url: '/admin/login',
        remoteAddress: '127.0.0.1',
        headers: {
          origin: env.CORS_ORIGIN,
          'x-forwarded-for': '198.51.100.27',
          'user-agent': 'test browser'
        },
        payload: { username: account.username, password: 'test-password' }
      });
      assert.equal(response.statusCode, 200);
      return capturedIp;
    } finally {
      await app.close();
    }
  };

  try {
    assert.equal(await login('127.0.0.1'), '198.51.100.27');
    assert.equal(await login('127.0.0.2'), '127.0.0.1');
  } finally {
    env.TRUSTED_PROXY_IP = previousTrustedProxy;
  }
});

test('login returns 503 before credential validation when rate-limit admission is unavailable', async (t) => {
  let credentialChecks = 0;
  t.mock.method(loginRateLimitService, 'admitAttempt', async () => {
    throw new Error('simulated Redis outage');
  });
  t.mock.method(authService, 'validateLogin', async () => {
    credentialChecks += 1;
    return null;
  });

  const app = buildApp();
  try {
    const response = await app.inject({
      method: 'POST',
      url: '/admin/login',
      headers: { origin: env.CORS_ORIGIN },
      payload: { username: 'test-user', password: 'not-a-real-password' }
    });

    assert.equal(response.statusCode, 503);
    assert.deepEqual(response.json(), { error: 'Login is temporarily unavailable' });
    assert.equal(credentialChecks, 0);
  } finally {
    await app.close();
  }
});

test('an admitted incorrect password returns the generic authentication error', async (t) => {
  let credentialChecks = 0;
  const admission = t.mock.method(loginRateLimitService, 'admitAttempt', async () => 'incorrect-login-reservation');
  t.mock.method(authService, 'validateLogin', async () => {
    credentialChecks += 1;
    return null;
  });

  const app = buildApp();
  try {
    const response = await app.inject({
      method: 'POST',
      url: '/admin/login',
      headers: { origin: env.CORS_ORIGIN },
      payload: { username: 'test-user', password: 'not-a-real-password' }
    });

    assert.equal(response.statusCode, 401);
    assert.deepEqual(response.json(), { error: 'Invalid credentials' });
    assert.equal(admission.mock.callCount(), 1);
    assert.equal(credentialChecks, 1);
  } finally {
    await app.close();
  }
});

test('does not create a session when successful reservation finalization fails', async (t) => {
  const account = {
    id: 'login-cleanup-account',
    username: 'login-cleanup-user',
    role: AccountRole.ADMIN
  };
  t.mock.method(loginRateLimitService, 'admitAttempt', async () => 'successful-login-reservation');
  t.mock.method(loginRateLimitService, 'finalizeAttempt', async () => {
    throw new Error('simulated Redis outage');
  });
  t.mock.method(authService, 'validateLogin', async () => ({
    account,
    passwordHash: 'test-password-hash'
  }));
  const createSession = t.mock.method(authService, 'createSession', async () => 'test-session-token');

  const app = buildApp();
  try {
    const response = await app.inject({
      method: 'POST',
      url: '/admin/login',
      headers: { origin: env.CORS_ORIGIN },
      payload: { username: account.username, password: 'valid-test-password' }
    });

    assert.equal(response.statusCode, 503);
    assert.deepEqual(response.json(), { error: 'Login is temporarily unavailable' });
    assert.equal(createSession.mock.callCount(), 0);
  } finally {
    await app.close();
  }
});

test('returns 503 when a failed reservation cannot be finalized', async (t) => {
  t.mock.method(loginRateLimitService, 'admitAttempt', async () => 'failed-login-reservation');
  t.mock.method(loginRateLimitService, 'finalizeAttempt', async () => {
    throw new Error('simulated Redis outage');
  });
  t.mock.method(authService, 'validateLogin', async () => null);

  const app = buildApp();
  try {
    const response = await app.inject({
      method: 'POST',
      url: '/admin/login',
      headers: { origin: env.CORS_ORIGIN },
      payload: { username: 'test-user', password: 'not-a-real-password' }
    });

    assert.equal(response.statusCode, 503);
    assert.deepEqual(response.json(), { error: 'Login is temporarily unavailable' });
  } finally {
    await app.close();
  }
});

test('client accounts can still log in when rate-limit admission succeeds', async (t) => {
  const account = {
    id: 'login-client-account',
    username: 'login-client-user',
    role: AccountRole.CLIENT
  };
  t.mock.method(loginRateLimitService, 'admitAttempt', async () => 'client-login-reservation');
  t.mock.method(loginRateLimitService, 'finalizeAttempt', async () => undefined);
  t.mock.method(authService, 'validateLogin', async () => ({
    account,
    passwordHash: 'test-password-hash'
  }));
  t.mock.method(authService, 'createSession', async () => 'client-session-token');

  const app = buildApp();
  try {
    const response = await app.inject({
      method: 'POST',
      url: '/admin/login',
      headers: { origin: env.CORS_ORIGIN },
      payload: { username: account.username, password: 'valid-test-password' }
    });

    assert.equal(response.statusCode, 200);
    assert.match(response.headers['set-cookie'] ?? '', /auth_token=client-session-token/);
  } finally {
    await app.close();
  }
});

test('login activity requires an administrator and excludes authentication secrets', async (t) => {
  let role: AccountRole = AccountRole.CLIENT;
  let existingAccountId = 'activity-account';
  const now = new Date();
  const authSession = {
    id: 'activity-auth-session',
    accountId: 'activity-account',
    revokedAt: null,
    expiresAt: new Date(Date.now() + 60_000),
    account: {
      id: 'activity-account',
      username: 'activity-client',
      role,
      enabled: true
    }
  };
  const loginActivitySession = {
    id: 'internal-session-id',
    accountId: 'activity-account',
    expiresAt: authSession.expiresAt,
    revokedAt: null,
    endReason: null,
    createdAt: now,
    browser: 'Chrome',
    browserVersion: '130',
    operatingSystem: 'Windows 10',
    deviceType: 'desktop',
    clientIp: '203.0.113.8',
    account: { username: 'activity-client', passwordHash: 'must-not-leak' },
    activities: [{
      id: 'public-login-event',
      event: SessionActivityType.LOGIN,
      occurredAt: now,
      token: 'must-not-leak'
    }]
  };
  const sessionDelegate = prisma.adminSession;
  const accountDelegate = prisma.adminAccount;
  const originalMethods = {
    findUnique: sessionDelegate.findUnique,
    count: sessionDelegate.count,
    findMany: sessionDelegate.findMany,
    findAccount: accountDelegate.findUnique
  };
  sessionDelegate.findUnique = (async () => ({
    ...authSession,
    account: { ...authSession.account, role }
  })) as unknown as typeof sessionDelegate.findUnique;
  sessionDelegate.count = (async () => 1) as typeof sessionDelegate.count;
  sessionDelegate.findMany = (async () => [loginActivitySession]) as typeof sessionDelegate.findMany;
  accountDelegate.findUnique = (async ({ where }: { where: { id: string } }) =>
    where.id === existingAccountId ? {
      id: existingAccountId,
      username: 'activity-client',
      role: AccountRole.CLIENT,
      enabled: true
    } : null) as unknown as typeof accountDelegate.findUnique;
  t.after(() => {
    sessionDelegate.findUnique = originalMethods.findUnique;
    sessionDelegate.count = originalMethods.count;
    sessionDelegate.findMany = originalMethods.findMany;
    accountDelegate.findUnique = originalMethods.findAccount;
  });
  type Transaction = {
    adminSession: {
      findMany: () => Promise<Array<{ id: string }>>;
    };
  };
  t.mock.method(PrismaClient.prototype, '$transaction', async (
    operation: ((transaction: Transaction) => Promise<unknown>) | unknown[],
    _options?: unknown
  ) => {
    if (typeof operation === 'function') {
      return operation({ adminSession: { findMany: async () => [] } });
    }
    return Promise.all(operation as Promise<unknown>[]);
  });

  const app = buildApp();
  try {
    const anonymous = await app.inject({
      method: 'GET',
      url: '/admin/login-activity'
    });
    assert.equal(anonymous.statusCode, 401);

    const token = authService.generateToken('activity-account', 'activity-auth-session');
    const request = () => app.inject({
      method: 'GET',
      url: '/admin/login-activity',
      headers: { cookie: `auth_token=${token}` }
    });

    const clientResponse = await request();
    assert.equal(clientResponse.statusCode, 403);
    const clientAccountHistory = await app.inject({
      method: 'GET',
      url: '/admin/accounts/activity-account/login-activity',
      headers: { cookie: `auth_token=${token}` }
    });
    assert.equal(clientAccountHistory.statusCode, 403);

    role = AccountRole.ADMIN;
    const adminResponse = await request();
    assert.equal(adminResponse.statusCode, 200);
    const body = adminResponse.body;
    const activity = adminResponse.json();
    assert.equal(activity.items[0].username, 'activity-client');
    assert.equal(activity.items[0].browser, 'Chrome');
    assert.equal(activity.items[0].clientIp, '203.0.113.8');
    assert.equal(body.includes(token), false);
    assert.equal(body.includes('must-not-leak'), false);
    assert.equal(body.includes('internal-session-id'), false);

    const accountHistory = await app.inject({
      method: 'GET',
      url: '/admin/accounts/activity-account/login-activity',
      headers: { cookie: `auth_token=${token}` }
    });
    assert.equal(accountHistory.statusCode, 200);
    const accountHistoryBody = accountHistory.body;
    const accountHistoryResult = accountHistory.json();
    assert.equal(accountHistoryResult.account.id, 'activity-account');
    assert.equal(accountHistoryResult.items[0].events[0].event, SessionActivityType.LOGIN);
    assert.equal(accountHistoryBody.includes(token), false);
    assert.equal(accountHistoryBody.includes('must-not-leak'), false);

    existingAccountId = '';
    const missingAccountHistory = await app.inject({
      method: 'GET',
      url: '/admin/accounts/missing-account/login-activity',
      headers: { cookie: `auth_token=${token}` }
    });
    assert.equal(missingAccountHistory.statusCode, 404);
  } finally {
    await app.close();
  }
});
