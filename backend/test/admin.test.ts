import './testDatabaseGuard';
import bcrypt from 'bcryptjs';
import test from 'node:test';
import assert from 'node:assert';
import { Prisma } from '@prisma/client';
import { buildApp } from '../src/app';
import prisma from '../src/db/prisma';
import { env } from '../src/config/env';
import { authService } from '../src/services/authService';
import { AccountOperationError, accountService } from '../src/services/accountService';
import { loginRateLimitService } from '../src/services/loginRateLimitService';
import { getQuestionnaireProgress } from '../src/engine/questionnaireProgress';
import { conversationService } from '../src/services/conversationService';
import {
  adminFollowUpService,
  FollowUpStatusConflictError
} from '../src/services/adminFollowUpService';

test.describe('Admin API', () => {
  let app: any;
  let cookie: string;

  const injectAdmin = (options: any) => app.inject({
    ...options,
    headers: { origin: env.CORS_ORIGIN, ...options.headers }
  });

  test.beforeEach(async () => {
    // Set up test credentials
    env.ADMIN_USERNAME = 'admin_test';
    // password123
    env.ADMIN_PASSWORD_HASH = bcrypt.hashSync('password123', 10);
    env.JWT_SECRET = 'test_secret_for_jwt';

    app = buildApp();
    await app.ready();

    await prisma.adminSessionActivity.deleteMany();
    await prisma.adminSession.deleteMany();
    await prisma.adminAccount.deleteMany();
    await prisma.adminAccount.create({
      data: {
        username: 'admin_test',
        passwordHash: env.ADMIN_PASSWORD_HASH,
        role: 'ADMIN'
      }
    });
    await prisma.lead.deleteMany();
    await prisma.conversation.deleteMany();

    const conv1 = await prisma.conversation.create({
      data: { channel: 'test', externalUserId: 'user1', isCompleted: true, data: {} }
    });

    await prisma.lead.create({
      data: {
        conversationId: conv1.id,
        name: 'John Doe',
        organization: 'Test Org',
        email: 'john@test.com',
        mobile: '1234',
        city: 'NY',
        preferredComm: '1',
        flowType: 'patent',
        answers: { patent_type: '1' }
      }
    });
  });

  test.afterEach(async () => {
    await prisma.adminSessionActivity.deleteMany();
    await prisma.adminSession.deleteMany();
    await app.close();
  });

  async function getAuthenticatedCookie() {
    const response = await injectAdmin({
      method: 'POST',
      url: '/admin/login',
      payload: { username: 'admin_test', password: 'password123' }
    });
    return `auth_token=${response.cookies.find((item: any) => item.name === 'auth_token').value}`;
  }

  async function createClient(username = 'client_one', password = 'client-password-123') {
    const response = await injectAdmin({
      method: 'POST',
      url: '/admin/accounts',
      headers: { cookie: await getAuthenticatedCookie() },
      payload: { username, password }
    });
    assert.strictEqual(response.statusCode, 201);
    return response.json().account as { id: string; username: string; role: string; enabled: boolean };
  }

  test('1. POST /admin/login handles valid and invalid credentials', async () => {
    const resFail = await injectAdmin({
      method: 'POST',
      url: '/admin/login',
      payload: { username: 'admin_test', password: 'wrongpassword' }
    });
    assert.strictEqual(resFail.statusCode, 401);

    const resSuccess = await injectAdmin({
      method: 'POST',
      url: '/admin/login',
      payload: { username: 'admin_test', password: 'password123' }
    });
    assert.strictEqual(resSuccess.statusCode, 200);

    const cookies = resSuccess.cookies;
    const authCookie = cookies.find((c: any) => c.name === 'auth_token');
    assert.ok(authCookie);
    assert.strictEqual(authCookie.httpOnly, true);
    assert.strictEqual(String(authCookie.sameSite).toLowerCase(), 'lax');
    assert.strictEqual(
      authCookie.secure,
      process.env.NODE_ENV === 'production' ? true : undefined
    );
    assert.strictEqual(authCookie.maxAge, env.ADMIN_SESSION_TTL_SECONDS);
    const payload = authService.verifyToken(authCookie.value);
    const adminAccount = await prisma.adminAccount.findFirstOrThrow({ where: { username: 'admin_test' } });
    assert.strictEqual(payload.sub, adminAccount.id);
    assert.strictEqual(payload.role, undefined);
    assert.strictEqual(payload.exp! - payload.iat!, env.ADMIN_SESSION_TTL_SECONDS);
    cookie = `auth_token=${authCookie.value}`;
  });

  test('1d. Login rejects missing and untrusted browser origins', async () => {
    const missingOrigin = await app.inject({
      method: 'POST',
      url: '/admin/login',
      payload: { username: 'admin_test', password: 'password123' }
    });
    assert.strictEqual(missingOrigin.statusCode, 403);

    const untrustedOrigin = await injectAdmin({
      method: 'POST',
      url: '/admin/login',
      headers: { origin: 'https://attacker.example' },
      payload: { username: 'admin_test', password: 'password123' }
    });
    assert.strictEqual(untrustedOrigin.statusCode, 403);
  });

  test('1h. Configured session lifetime is shared by the JWT and cookie', async () => {
    const originalTtl = env.ADMIN_SESSION_TTL_SECONDS;
    env.ADMIN_SESSION_TTL_SECONDS = 3600;
    try {
      const response = await injectAdmin({
        method: 'POST',
        url: '/admin/login',
        payload: { username: 'admin_test', password: 'password123' }
      });
      const authCookie = response.cookies.find((item: any) => item.name === 'auth_token');
      assert.strictEqual(response.statusCode, 200);
      assert.strictEqual(authCookie.maxAge, 3600);
      const payload = authService.verifyToken(authCookie.value);
      assert.strictEqual(payload.exp! - payload.iat!, 3600);
    } finally {
      env.ADMIN_SESSION_TTL_SECONDS = originalTtl;
    }
  });

  test('1e. Admin session endpoint requires a valid active session', async () => {
    const unauthenticated = await injectAdmin({ method: 'GET', url: '/admin/session' });
    assert.strictEqual(unauthenticated.statusCode, 401);

    const login = await injectAdmin({
      method: 'POST',
      url: '/admin/login',
      payload: { username: 'admin_test', password: 'password123' }
    });
    const token = login.cookies.find((item: any) => item.name === 'auth_token').value;
    const authenticated = await injectAdmin({
      method: 'GET',
      url: '/admin/session',
      headers: { cookie: `auth_token=${token}` }
    });
    assert.strictEqual(authenticated.statusCode, 200);
    const session = authenticated.json();
    const account = await prisma.adminAccount.findFirstOrThrow({ where: { username: 'admin_test' } });
    assert.deepStrictEqual(session, {
      authenticated: true,
      account: {
        id: account.id,
        username: account.username,
        role: account.role
      }
    });
    assert.strictEqual('passwordHash' in session.account, false);
    assert.strictEqual('sessionId' in session.account, false);
  });

  test('login activity is administrator-only and does not expose authentication secrets', async () => {
    const client = await createClient('activity_client');
    const login = await injectAdmin({
      method: 'POST',
      url: '/admin/login',
      headers: {
        'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36'
      },
      payload: { username: client.username, password: 'client-password-123' }
    });
    const clientToken = login.cookies.find((item: any) => item.name === 'auth_token').value;
    const clientCookie = `auth_token=${clientToken}`;
    const adminCookie = await getAuthenticatedCookie();
    const activityResponse = await injectAdmin({
      method: 'GET',
      url: '/admin/login-activity?username=activity_client&status=active',
      headers: { cookie: adminCookie }
    });
    assert.strictEqual(activityResponse.statusCode, 200);
    const activity = activityResponse.json();
    assert.strictEqual(activity.total, 1);
    assert.strictEqual(activity.items[0].username, client.username);
    assert.strictEqual(activity.items[0].status, 'active');
    assert.strictEqual(activity.items[0].browser, 'Chrome');
    assert.strictEqual(activity.items[0].lastActivityAt, null);
    assert.strictEqual(JSON.stringify(activity).includes(clientToken), false);
    assert.strictEqual(JSON.stringify(activity).includes('client-password-123'), false);

    const clientRequest = await injectAdmin({
      method: 'GET',
      url: '/admin/login-activity',
      headers: { cookie: clientCookie }
    });
    assert.strictEqual(clientRequest.statusCode, 403);
  });

  test('an expired session is rejected and its expiry is recorded once', async () => {
    const login = await injectAdmin({
      method: 'POST',
      url: '/admin/login',
      payload: { username: 'admin_test', password: 'password123' }
    });
    const token = login.cookies.find((item: any) => item.name === 'auth_token').value;
    const sessionId = authService.verifyToken(token).sid as string;
    await prisma.adminSession.update({
      where: { id: sessionId },
      data: { expiresAt: new Date(Date.now() - 1000) }
    });

    const expiredRequest = await injectAdmin({
      method: 'GET',
      url: '/admin/session',
      headers: { cookie: `auth_token=${token}` }
    });
    assert.strictEqual(expiredRequest.statusCode, 401);
    const expiredSession = await prisma.adminSession.findUniqueOrThrow({ where: { id: sessionId } });
    assert.strictEqual(expiredSession.endReason, 'EXPIRED');
    assert.strictEqual(
      await prisma.adminSessionActivity.count({ where: { sessionId, event: 'EXPIRED' } }),
      1
    );
  });

  test('a second login revokes the first session for that account only', async () => {
    const firstClient = await createClient('single_session_client');
    const otherClient = await createClient('independent_client');
    const login = async (username: string) => injectAdmin({
      method: 'POST',
      url: '/admin/login',
      payload: { username, password: 'client-password-123' }
    });
    const firstLogin = await login(firstClient.username);
    const firstToken = firstLogin.cookies.find((item: any) => item.name === 'auth_token').value;
    const otherLogin = await login(otherClient.username);
    const otherToken = otherLogin.cookies.find((item: any) => item.name === 'auth_token').value;
    const secondLogin = await login(firstClient.username);
    const secondToken = secondLogin.cookies.find((item: any) => item.name === 'auth_token').value;

    const requestWithToken = (token: string) => injectAdmin({
      method: 'GET',
      url: '/admin/session',
      headers: { cookie: `auth_token=${token}` }
    });
    assert.strictEqual((await requestWithToken(firstToken)).statusCode, 401);
    assert.strictEqual((await requestWithToken(secondToken)).statusCode, 200);
    assert.strictEqual((await requestWithToken(otherToken)).statusCode, 200);

    const replacedSession = await prisma.adminSession.findFirstOrThrow({
      where: { accountId: firstClient.id, endReason: 'REPLACED' }
    });
    const replacementEvent = await prisma.adminSessionActivity.findFirstOrThrow({
      where: { sessionId: replacedSession.id }
    });
    assert.strictEqual(replacementEvent.event, 'REPLACED');
    const independentSession = await prisma.adminSession.findFirstOrThrow({
      where: { accountId: otherClient.id }
    });
    assert.strictEqual(independentSession.revokedAt, null);
  });

  test('account API normalizes unique usernames, fixes the CLIENT role, and blocks client management calls', async () => {
    const client = await createClient(' Client.One ');
    assert.strictEqual(client.username, 'client.one');
    assert.strictEqual(client.role, 'CLIENT');
    assert.strictEqual(client.enabled, true);
    assert.strictEqual('passwordHash' in client, false);

    const adminCookie = await getAuthenticatedCookie();
    const duplicate = await injectAdmin({
      method: 'POST',
      url: '/admin/accounts',
      headers: { cookie: adminCookie },
      payload: { username: 'CLIENT.ONE', password: 'another-client-password' }
    });
    assert.strictEqual(duplicate.statusCode, 409);
    await assert.rejects(
      prisma.adminAccount.create({
        data: {
          username: 'CLIENT.ONE',
          passwordHash: env.ADMIN_PASSWORD_HASH,
          role: 'CLIENT'
        }
      }),
      (error: unknown) =>
        error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002'
    );

    const roleEscalation = await injectAdmin({
      method: 'POST',
      url: '/admin/accounts',
      headers: { cookie: adminCookie },
      payload: { username: 'escalation', password: 'client-password-123', role: 'ADMIN' }
    });
    assert.strictEqual(roleEscalation.statusCode, 400);
    const updateRoleEscalation = await injectAdmin({
      method: 'PATCH',
      url: `/admin/accounts/${client.id}`,
      headers: { cookie: adminCookie },
      payload: { enabled: true, role: 'ADMIN' }
    });
    assert.strictEqual(updateRoleEscalation.statusCode, 400);

    const clientLogin = await injectAdmin({
      method: 'POST',
      url: '/admin/login',
      payload: { username: 'CLIENT.ONE', password: 'client-password-123' }
    });
    assert.strictEqual(clientLogin.statusCode, 200);
    const clientToken = clientLogin.cookies.find((item: any) => item.name === 'auth_token').value;
    assert.strictEqual(authService.verifyToken(clientToken).sub, client.id);

    const normalDashboardApi = await injectAdmin({
      method: 'GET',
      url: '/admin/session',
      headers: { cookie: `auth_token=${clientToken}` }
    });
    assert.strictEqual(normalDashboardApi.statusCode, 200);
    const clientAccount = await prisma.adminAccount.findUnique({ where: { id: client.id } });
    assert.ok(clientAccount);
    const clientSession = await prisma.adminSession.findFirstOrThrow({
      where: { accountId: client.id }
    });
    const mismatchedSubject = authService.generateToken('another-account-id', clientSession.id);
    const mismatchedSession = await injectAdmin({
      method: 'GET',
      url: '/admin/session',
      headers: { cookie: `auth_token=${mismatchedSubject}` }
    });
    assert.strictEqual(mismatchedSession.statusCode, 401);

    for (const request of [
      { method: 'GET', url: '/admin/accounts' },
      { method: 'POST', url: '/admin/accounts', payload: { username: 'client_two', password: 'client-password-123' } },
      { method: 'PATCH', url: `/admin/accounts/${client.id}`, payload: { enabled: false } },
      { method: 'DELETE', url: `/admin/accounts/${client.id}` },
      { method: 'GET', url: '/admin/login-activity' },
      { method: 'POST', url: `/admin/accounts/${client.id}/password`, payload: { password: 'new-client-password' } }
    ]) {
      const response = await injectAdmin({
        ...request,
        headers: { cookie: `auth_token=${clientToken}` }
      });
      assert.strictEqual(response.statusCode, 403, `${request.method} ${request.url}`);
    }
  });

  test('disabling a client prevents login and revokes existing sessions', async () => {
    const client = await createClient();
    const clientLogin = await injectAdmin({
      method: 'POST',
      url: '/admin/login',
      payload: { username: client.username, password: 'client-password-123' }
    });
    const clientToken = clientLogin.cookies.find((item: any) => item.name === 'auth_token').value;
    const adminCookie = await getAuthenticatedCookie();

    const disabled = await injectAdmin({
      method: 'PATCH',
      url: `/admin/accounts/${client.id}`,
      headers: { cookie: adminCookie },
      payload: { enabled: false }
    });
    assert.strictEqual(disabled.statusCode, 200);
    assert.strictEqual(disabled.json().account.enabled, false);

    const existingSession = await injectAdmin({
      method: 'GET',
      url: '/admin/session',
      headers: { cookie: `auth_token=${clientToken}` }
    });
    assert.strictEqual(existingSession.statusCode, 401);
    const revokedSession = await prisma.adminSession.findFirstOrThrow({ where: { accountId: client.id } });
    assert.strictEqual(revokedSession.endReason, 'ACCOUNT_DISABLED');
    assert.strictEqual(
      (await prisma.adminSessionActivity.findFirstOrThrow({ where: { sessionId: revokedSession.id } })).event,
      'ACCOUNT_DISABLED'
    );

    const disabledLogin = await injectAdmin({
      method: 'POST',
      url: '/admin/login',
      payload: { username: client.username, password: 'client-password-123' }
    });
    assert.strictEqual(disabledLogin.statusCode, 401);

    const reenabled = await injectAdmin({
      method: 'PATCH',
      url: `/admin/accounts/${client.id}`,
      headers: { cookie: adminCookie },
      payload: { enabled: true }
    });
    assert.strictEqual(reenabled.statusCode, 200);

    const removal = await injectAdmin({
      method: 'DELETE',
      url: `/admin/accounts/${client.id}`,
      headers: { cookie: adminCookie }
    });
    assert.strictEqual(removal.statusCode, 200);
    assert.strictEqual(removal.json().account.enabled, false);
  });

  test('resetting a client password revokes sessions and rejects the previous password', async () => {
    const client = await createClient();
    const otherClient = await createClient('client_two');
    const clientLogin = await injectAdmin({
      method: 'POST',
      url: '/admin/login',
      payload: { username: client.username, password: 'client-password-123' }
    });
    const clientToken = clientLogin.cookies.find((item: any) => item.name === 'auth_token').value;
    const secondClientLogin = await injectAdmin({
      method: 'POST',
      url: '/admin/login',
      payload: { username: client.username, password: 'client-password-123' }
    });
    const secondClientToken = secondClientLogin.cookies.find((item: any) => item.name === 'auth_token').value;
    const otherClientLogin = await injectAdmin({
      method: 'POST',
      url: '/admin/login',
      payload: { username: otherClient.username, password: 'client-password-123' }
    });
    const otherClientToken = otherClientLogin.cookies.find((item: any) => item.name === 'auth_token').value;

    const reset = await injectAdmin({
      method: 'POST',
      url: `/admin/accounts/${client.id}/password`,
      headers: { cookie: await getAuthenticatedCookie() },
      payload: { password: 'client-password-456' }
    });
    assert.strictEqual(reset.statusCode, 200);
    const resetSession = await prisma.adminSession.findFirstOrThrow({
      where: { accountId: client.id, endReason: 'PASSWORD_RESET' }
    });
    assert.strictEqual(
      (await prisma.adminSessionActivity.findFirstOrThrow({ where: { sessionId: resetSession.id } })).event,
      'PASSWORD_RESET'
    );

    const oldSession = await injectAdmin({
      method: 'GET',
      url: '/admin/session',
      headers: { cookie: `auth_token=${clientToken}` }
    });
    assert.strictEqual(oldSession.statusCode, 401);
    const secondOldSession = await injectAdmin({
      method: 'GET',
      url: '/admin/session',
      headers: { cookie: `auth_token=${secondClientToken}` }
    });
    assert.strictEqual(secondOldSession.statusCode, 401);
    const otherAccountSession = await injectAdmin({
      method: 'GET',
      url: '/admin/session',
      headers: { cookie: `auth_token=${otherClientToken}` }
    });
    assert.strictEqual(otherAccountSession.statusCode, 200);

    const oldPassword = await injectAdmin({
      method: 'POST',
      url: '/admin/login',
      payload: { username: client.username, password: 'client-password-123' }
    });
    assert.strictEqual(oldPassword.statusCode, 401);
    const newPassword = await injectAdmin({
      method: 'POST',
      url: '/admin/login',
      payload: { username: client.username, password: 'client-password-456' }
    });
    assert.strictEqual(newPassword.statusCode, 200);
  });

  test('the last active administrator cannot be disabled', async () => {
    const admin = await prisma.adminAccount.findFirstOrThrow({ where: { username: 'admin_test' } });
    await assert.rejects(
      accountService.disable(admin.id),
      (error: unknown) =>
        error instanceof AccountOperationError &&
        error.statusCode === 409 &&
        /last active administrator/.test(error.message)
    );
  });

  test('1f. An expired server-side session is rejected even with an unexpired JWT', async () => {
    const admin = await prisma.adminAccount.findFirstOrThrow({ where: { username: 'admin_test' } });
    const session = await prisma.adminSession.create({
      data: { accountId: admin.id, expiresAt: new Date(Date.now() - 1_000) }
    });
    const token = authService.generateToken(admin.id, session.id);
    const response = await injectAdmin({
      method: 'GET',
      url: '/admin/session',
      headers: { cookie: `auth_token=${token}` }
    });
    assert.strictEqual(response.statusCode, 401);
  });

  test('1g. State-changing admin requests reject untrusted origins', async () => {
    const login = await injectAdmin({
      method: 'POST',
      url: '/admin/login',
      payload: { username: 'admin_test', password: 'password123' }
    });
    const token = login.cookies.find((item: any) => item.name === 'auth_token').value;
    const response = await injectAdmin({
      method: 'PATCH',
      url: '/admin/leads/not-a-lead/status',
      headers: {
        origin: 'https://attacker.example',
        cookie: `auth_token=${token}`
      },
      payload: { status: 'CONTACTED' }
    });
    assert.strictEqual(response.statusCode, 403);
  });

  test('1a. POST /admin/login limits repeated failures per IP and username', async () => {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const response = await injectAdmin({
        method: 'POST',
        url: '/admin/login',
        payload: { username: 'admin_test', password: 'wrongpassword' }
      });
      assert.strictEqual(response.statusCode, 401);
      assert.deepStrictEqual(JSON.parse(response.payload), { error: 'Invalid credentials' });
    }

    const limitedResponse = await injectAdmin({
      method: 'POST',
      url: '/admin/login',
      payload: { username: 'ADMIN_TEST', password: 'wrongpassword' }
    });
    assert.strictEqual(limitedResponse.statusCode, 429);
    assert.strictEqual(JSON.parse(limitedResponse.payload).statusCode, 429);
    assert.strictEqual(JSON.parse(limitedResponse.payload).message, 'Too many login attempts');

    const differentUsernameResponse = await injectAdmin({
      method: 'POST',
      url: '/admin/login',
      payload: { username: 'another-user', password: 'wrongpassword' }
    });
    assert.strictEqual(differentUsernameResponse.statusCode, 401);
  });

  test('1b. successful logins do not consume the failed-attempt budget', async () => {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const response = await injectAdmin({
        method: 'POST',
        url: '/admin/login',
        payload: { username: 'admin_test', password: 'password123' }
      });
      assert.strictEqual(response.statusCode, 200);
    }

    const failedResponse = await injectAdmin({
      method: 'POST',
      url: '/admin/login',
      payload: { username: 'admin_test', password: 'wrongpassword' }
    });
    assert.strictEqual(failedResponse.statusCode, 401);
  });

  test('1c. successful login resets previous failed attempts', async () => {
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const response = await injectAdmin({
        method: 'POST',
        url: '/admin/login',
        payload: { username: 'admin_test', password: 'wrongpassword' }
      });
      assert.strictEqual(response.statusCode, 401);
    }

    const successResponse = await injectAdmin({
      method: 'POST',
      url: '/admin/login',
      payload: { username: 'admin_test', password: 'password123' }
    });
    assert.strictEqual(successResponse.statusCode, 200);

    for (let attempt = 0; attempt < 5; attempt += 1) {
      const response = await injectAdmin({
        method: 'POST',
        url: '/admin/login',
        payload: { username: 'admin_test', password: 'wrongpassword' }
      });
      assert.strictEqual(response.statusCode, 401);
    }
  });

  test('1i. Redis admission failures fail closed', async () => {
    const originalAdmitAttempt = loginRateLimitService.admitAttempt.bind(loginRateLimitService);

    try {
      loginRateLimitService.admitAttempt = async () => { throw new Error('redis unavailable'); };

      const response = await injectAdmin({
        method: 'POST',
        url: '/admin/login',
        payload: { username: 'admin_test', password: 'wrongpassword' }
      });

      assert.strictEqual(response.statusCode, 503);
      assert.deepStrictEqual(JSON.parse(response.payload), { error: 'Login is temporarily unavailable' });
    } finally {
      loginRateLimitService.admitAttempt = originalAdmitAttempt;
    }
  });

  test('2. Protected endpoint without auth returns 401', async () => {
    const res = await injectAdmin({
      method: 'GET',
      url: '/admin/leads'
    });
    assert.strictEqual(res.statusCode, 401);
  });

  test('3. GET /admin/leads returns list of leads and pagination', async () => {
    // Get valid cookie first
    const loginRes = await injectAdmin({
      method: 'POST',
      url: '/admin/login',
      payload: { username: 'admin_test', password: 'password123' }
    });
    const validCookie = `auth_token=${loginRes.cookies.find((c: any) => c.name === 'auth_token').value}`;

    const res = await injectAdmin({
      method: 'GET',
      url: '/admin/leads',
      headers: { cookie: validCookie }
    });

    assert.strictEqual(res.statusCode, 200);
    const body = JSON.parse(res.payload);
    assert.strictEqual(body.leads.length, 1);
    assert.strictEqual(body.leads[0].name, 'John Doe');
    assert.strictEqual(body.leads[0].status, 'NEW');
    assert.ok(!body.leads[0].answers); // Full answers not included in list
    assert.strictEqual(body.pagination.total, 1);
  });

  test('3b. GET /admin/conversations returns incomplete conversations only', async () => {
    await prisma.conversation.create({
      data: {
        channel: 'whatsapp',
        externalUserId: '15551234567@s.whatsapp.net',
        currentQuestionId: 'patent_type',
        data: {
          flowType: 'patent',
          _conversationMeta: { continuityPrompt: 'incomplete' },
          legacy_answer: 'Saved legacy response'
        },
        isCompleted: false
      }
    });

    const unauthenticated = await injectAdmin({
      method: 'GET',
      url: '/admin/conversations'
    });
    assert.strictEqual(unauthenticated.statusCode, 401);

    const loginRes = await injectAdmin({
      method: 'POST',
      url: '/admin/login',
      payload: { username: 'admin_test', password: 'password123' }
    });
    const validCookie = `auth_token=${loginRes.cookies.find((c: any) => c.name === 'auth_token').value}`;

    const res = await injectAdmin({
      method: 'GET',
      url: '/admin/conversations',
      headers: { cookie: validCookie }
    });

    assert.strictEqual(res.statusCode, 200);
    const body = JSON.parse(res.payload);
    assert.strictEqual(body.conversations.length, 1);
    assert.deepStrictEqual(body.conversations[0], {
      id: body.conversations[0].id,
      channel: 'whatsapp',
      externalUserId: '15551234567@s.whatsapp.net',
      currentQuestionId: 'patent_type',
      isCompleted: false,
      createdAt: body.conversations[0].createdAt,
      updatedAt: body.conversations[0].updatedAt,
      progress: { answered: 0, total: 10, percentage: 0 }
    });
    assert.strictEqual('data' in body.conversations[0], false);

    const unauthenticatedDetail = await injectAdmin({
      method: 'GET',
      url: `/admin/conversations/${body.conversations[0].id}`
    });
    assert.strictEqual(unauthenticatedDetail.statusCode, 401);

    const detail = await injectAdmin({
      method: 'GET',
      url: `/admin/conversations/${body.conversations[0].id}`,
      headers: { cookie: validCookie }
    });
    assert.strictEqual(detail.statusCode, 200);
    const detailBody = JSON.parse(detail.payload);
    assert.deepStrictEqual(detailBody.conversation, {
      id: body.conversations[0].id,
      channel: 'whatsapp',
      externalUserId: '15551234567@s.whatsapp.net',
      currentQuestionId: 'patent_type',
      isCompleted: false,
      createdAt: body.conversations[0].createdAt,
      updatedAt: body.conversations[0].updatedAt,
      data: {
        flowType: 'patent',
        _conversationMeta: { continuityPrompt: 'incomplete' },
        legacy_answer: 'Saved legacy response'
      },
      progress: { answered: 0, total: 10, percentage: 0 },
      decodedAnswers: [{
        questionId: 'legacy_answer',
        questionLabel: 'Legacy Answer',
        rawValue: 'Saved legacy response',
        displayValue: 'Saved legacy response'
      }]
    });

    const completed = await prisma.conversation.findFirst({
      where: { channel: 'test', externalUserId: 'user1' }
    });
    const completedDetail = await injectAdmin({
      method: 'GET',
      url: `/admin/conversations/${completed?.id}`,
      headers: { cookie: validCookie }
    });
    assert.strictEqual(completedDetail.statusCode, 404);

    const missingDetail = await injectAdmin({
      method: 'GET',
      url: '/admin/conversations/missing-conversation',
      headers: { cookie: validCookie }
    });
    assert.strictEqual(missingDetail.statusCode, 404);
  });

  test('3c. Incomplete conversation progress follows all five questionnaire paths', async () => {
    const validCookie = await getAuthenticatedCookie();
    const cases = [
      {
        flowType: 'patent',
        currentQuestionId: 'patent_stage',
        data: {
          flowType: 'patent',
          main_menu: '1',
          patent_type: '9',
          _conversationMeta: { continuityPrompt: 'incomplete' },
          shared_mobile: '15551234567'
        },
        expected: { answered: 2, total: 10, percentage: 20 }
      },
      {
        flowType: 'trademark',
        currentQuestionId: 'shared_name',
        data: {
          flowType: 'trademark',
          main_menu: '2',
          trademark_what: '1',
          trademark_desc: 'A product',
          trademark_usage: '1',
          trademark_service: '1',
          trademark_class: '',
          _conversationMeta: { continuityPrompt: 'incomplete' }
        },
        expected: { answered: 5, total: 11, percentage: 45 }
      },
      {
        flowType: 'design',
        currentQuestionId: 'design_disclosure',
        data: {
          flowType: 'design',
          main_menu: '3',
          design_product: 'A product',
          design_distinctive: '1'
        },
        expected: { answered: 3, total: 10, percentage: 30 }
      },
      {
        flowType: 'copyright',
        currentQuestionId: 'shared_email',
        data: {
          flowType: 'copyright',
          main_menu: '4',
          copyright_type: '1',
          copyright_completion: '1',
          copyright_assistance: '1',
          shared_name: 'Taylor',
          shared_org: 'Example'
        },
        expected: { answered: 6, total: 9, percentage: 67 }
      },
      {
        flowType: 'notsure',
        currentQuestionId: 'shared_name',
        data: {
          flowType: 'notsure',
          main_menu: '5',
          notsure_desc: 'An idea'
        },
        expected: { answered: 2, total: 7, percentage: 29 }
      }
    ] as const;

    const created = await Promise.all(cases.map((item, index) => prisma.conversation.create({
      data: {
        channel: 'whatsapp',
        externalUserId: `progress-${item.flowType}-${index}`,
        currentQuestionId: item.currentQuestionId,
        data: item.data,
        isCompleted: false
      }
    })));
    const preSelection = await prisma.conversation.create({
      data: {
        channel: 'whatsapp',
        externalUserId: 'progress-before-selection',
        currentQuestionId: 'main_menu',
        data: { _conversationMeta: { continuityPrompt: 'incomplete' }, shared_mobile: '15550000000' },
        isCompleted: false
      }
    });

    const listResponse = await injectAdmin({
      method: 'GET',
      url: '/admin/conversations',
      headers: { cookie: validCookie }
    });
    assert.strictEqual(listResponse.statusCode, 200);
    const list = JSON.parse(listResponse.payload).conversations;
    for (const [index, item] of cases.entries()) {
      const row = list.find((conversation: any) => conversation.id === created[index].id);
      assert.deepStrictEqual(row.progress, item.expected, item.flowType);
      assert.strictEqual('data' in row, false, `${item.flowType} list response must not expose raw data`);

      const detailResponse = await injectAdmin({
        method: 'GET',
        url: `/admin/conversations/${created[index].id}`,
        headers: { cookie: validCookie }
      });
      assert.strictEqual(detailResponse.statusCode, 200);
      const detail = JSON.parse(detailResponse.payload).conversation;
      assert.deepStrictEqual(detail.progress, item.expected, `${item.flowType} detail progress`);
    }

    const preSelectionRow = list.find((conversation: any) => conversation.id === preSelection.id);
    assert.deepStrictEqual(preSelectionRow.progress, { answered: 0, total: 0, percentage: 0 });
    assert.strictEqual('data' in preSelectionRow, false);
    assert.deepStrictEqual(
      getQuestionnaireProgress('shared_phone_time', {
        flowType: 'patent',
        main_menu: '1',
        patent_type: '9',
        patent_stage: '1',
        patent_service: '1',
        patent_desc: 'An invention',
        shared_name: 'Taylor',
        shared_org: 'Example',
        shared_email: 'taylor@example.com',
        shared_city: 'Boston',
        shared_comm: '2'
      }),
      { answered: 10, total: 11, percentage: 91 },
      'Phone Call includes the conditional shared_phone_time question'
    );
    assert.deepStrictEqual(
      getQuestionnaireProgress('shared_comm', {
        flowType: 'patent',
        main_menu: '1',
        patent_type: '9',
        patent_stage: '1',
        patent_service: '1',
        patent_desc: 'An invention',
        shared_name: 'Taylor',
        shared_org: 'Example',
        shared_email: 'taylor@example.com',
        shared_city: 'Boston',
        shared_comm: '1'
      }),
      { answered: 10, total: 10, percentage: 100 },
      'Non-phone communication does not include shared_phone_time'
    );
    assert.deepStrictEqual(
      getQuestionnaireProgress('design_disclosure', {
        flowType: 'design',
        main_menu: '3',
        design_product: 'A product',
        design_distinctive: '1',
        shared_comm: '2'
      }),
      { answered: 4, total: 11, percentage: 36 },
      'A valid saved Phone Call preference adds the conditional shared_phone_time step'
    );
  });

  test('4. FlowType filtering and search works', async () => {
    const loginRes = await injectAdmin({
      method: 'POST',
      url: '/admin/login',
      payload: { username: 'admin_test', password: 'password123' }
    });
    const validCookie = `auth_token=${loginRes.cookies.find((c: any) => c.name === 'auth_token').value}`;

    // Valid flowType
    const res1 = await injectAdmin({
      method: 'GET',
      url: '/admin/leads?flowType=patent',
      headers: { cookie: validCookie }
    });
    assert.strictEqual(JSON.parse(res1.payload).leads.length, 1);

    // A supported flow type with no matching lead remains a valid query.
    const res2 = await injectAdmin({
      method: 'GET',
      url: '/admin/leads?flowType=trademark',
      headers: { cookie: validCookie }
    });
    assert.strictEqual(JSON.parse(res2.payload).leads.length, 0);

    // Search
    const res3 = await injectAdmin({
      method: 'GET',
      url: '/admin/leads?search=John',
      headers: { cookie: validCookie }
    });
    assert.strictEqual(JSON.parse(res3.payload).leads.length, 1);
  });

  test('4b. Invalid pagination values return HTTP 400', async () => {
    const loginRes = await injectAdmin({
      method: 'POST',
      url: '/admin/login',
      payload: { username: 'admin_test', password: 'password123' }
    });
    const validCookie = `auth_token=${loginRes.cookies.find((c: any) => c.name === 'auth_token').value}`;

    const invalidQueries = [
      'page=0', 'page=-1', 'page=1.5', 'page=2abc',
      'limit=0', 'limit=-1', 'limit=1.5', 'limit=20abc', 'limit=101'
    ];
    for (const query of invalidQueries) {
      const response = await injectAdmin({
        method: 'GET',
        url: `/admin/leads?${query}`,
        headers: { cookie: validCookie }
      });
      assert.strictEqual(response.statusCode, 400, query);
    }
  });

  test('4c. GET /admin/leads validates every supplied query parameter', async () => {
    const loginRes = await injectAdmin({
      method: 'POST',
      url: '/admin/login',
      payload: { username: 'admin_test', password: 'password123' }
    });
    const validCookie = `auth_token=${loginRes.cookies.find((c: any) => c.name === 'auth_token').value}`;
    const request = (query: string) => injectAdmin({
      method: 'GET',
      url: `/admin/leads?${query}`,
      headers: { cookie: validCookie }
    });

    const validQueries = [
      ...['NEW', 'CONTACTED', 'QUALIFIED', 'IN_PROGRESS', 'ON_HOLD', 'CONVERTED', 'NOT_INTERESTED', 'CLOSED']
        .map((status) => `status=${status}`),
      'source=whatsapp', 'source=simulator',
      ...['patent', 'trademark', 'design', 'copyright', 'notsure']
        .map((flowType) => `flowType=${flowType}`),
      'city=Boston', 'search=John',
      'dateFrom=2026-01-01', 'dateTo=2026-12-31',
      'sortBy=createdAt', 'sortBy=name', 'sortBy=flowType',
      'sortOrder=asc', 'sortOrder=desc', 'page=1', 'limit=1'
    ];
    for (const query of validQueries) {
      const response = await request(query);
      assert.strictEqual(response.statusCode, 200, query);
    }

    const invalidQueries = [
      'status=INVALID', 'source=invalid', 'flowType=invalid',
      'dateFrom=not-a-date', 'dateTo=not-a-date',
      'dateFrom=2026-02-30', 'dateFrom=2026-02-02&dateTo=2026-02-01',
      'sortBy=invalid', 'sortOrder=invalid',
      'status=NEW&status=CLOSED', 'city=Boston&city=Seattle'
    ];
    for (const query of invalidQueries) {
      const response = await request(query);
      assert.strictEqual(response.statusCode, 400, query);
    }
  });

  test('4d. Valid combinations of lead filters continue to work', async () => {
    const validCookie = await getAuthenticatedCookie();
    const conversation = await prisma.conversation.create({
      data: { channel: 'whatsapp', externalUserId: 'valid-query-user', isCompleted: true, data: {} }
    });
    const expectedLead = await prisma.lead.create({
      data: {
        conversationId: conversation.id,
        name: 'Valid Query Lead',
        organization: 'Query Org',
        email: 'query@test.com',
        mobile: '5551234',
        city: 'Boston',
        preferredComm: '1',
        flowType: 'patent',
        answers: {}
      }
    });

    const response = await injectAdmin({
      method: 'GET',
      url: '/admin/leads?status=NEW&city=Boston&source=whatsapp&flowType=patent&search=Valid&dateFrom=2000-01-01&dateTo=2099-01-01&sortBy=name&sortOrder=asc&page=1&limit=1',
      headers: { cookie: validCookie }
    });
    assert.strictEqual(response.statusCode, 200);
    const body = JSON.parse(response.payload);
    assert.strictEqual(body.leads.length, 1);
    assert.strictEqual(body.leads[0].id, expectedLead.id);
    assert.strictEqual(body.pagination.page, 1);
    assert.strictEqual(body.pagination.limit, 1);
  });

  test('4e. Omitted pagination and sorting use the established defaults', async () => {
    const loginRes = await injectAdmin({
      method: 'POST',
      url: '/admin/login',
      payload: { username: 'admin_test', password: 'password123' }
    });
    const validCookie = `auth_token=${loginRes.cookies.find((c: any) => c.name === 'auth_token').value}`;
    const conversation = await prisma.conversation.create({
      data: { channel: 'test', externalUserId: 'newest-lead-user', isCompleted: true, data: {} }
    });
    await prisma.lead.create({
      data: {
        conversationId: conversation.id,
        name: 'Aaron Test Lead',
        organization: 'Test Org',
        email: 'newest@test.com',
        mobile: '5678',
        city: 'NY',
        preferredComm: '1',
        flowType: 'patent',
        answers: {},
        createdAt: new Date(Date.now() + 60_000)
      }
    });

    const response = await injectAdmin({
      method: 'GET',
      url: '/admin/leads',
      headers: { cookie: validCookie }
    });
    assert.strictEqual(response.statusCode, 200);
    const body = JSON.parse(response.payload);
    assert.strictEqual(body.pagination.page, 1);
    assert.strictEqual(body.pagination.limit, 20);
    assert.strictEqual(body.leads[0].name, 'Aaron Test Lead');
  });

  test('5. GET /admin/leads/:id returns full lead with decoded answers', async () => {
    const loginRes = await injectAdmin({
      method: 'POST',
      url: '/admin/login',
      payload: { username: 'admin_test', password: 'password123' }
    });
    const validCookie = `auth_token=${loginRes.cookies.find((c: any) => c.name === 'auth_token').value}`;

    const listRes = await injectAdmin({
      method: 'GET',
      url: '/admin/leads',
      headers: { cookie: validCookie }
    });
    const leadId = JSON.parse(listRes.payload).leads[0].id;

    const res = await injectAdmin({
      method: 'GET',
      url: `/admin/leads/${leadId}`,
      headers: { cookie: validCookie }
    });

    assert.strictEqual(res.statusCode, 200);
    const body = JSON.parse(res.payload);
    assert.strictEqual(body.lead.name, 'John Doe');
    assert.strictEqual(body.lead.status, 'NEW');
    assert.strictEqual(body.lead.answers, undefined);
    assert.ok(body.lead.decodedAnswers);

    const decoded = body.lead.decodedAnswers.find((d: any) => d.questionId === 'patent_type');
    assert.strictEqual(decoded.displayValue, 'Pharmaceutical');
    assert.deepStrictEqual(
      body.lead.decodedAnswers.map((answer: any) => answer.questionId),
      ['patent_type']
    );

    const statusRes = await injectAdmin({
      method: 'PATCH',
      url: `/admin/leads/${leadId}/status`,
      headers: { cookie: validCookie },
      payload: { status: 'CONTACTED' }
    });
    assert.strictEqual(statusRes.statusCode, 200);
    const statusBody = JSON.parse(statusRes.payload);
    assert.deepStrictEqual(statusBody.lead.decodedAnswers, body.lead.decodedAnswers);
  });

  test('5b. GET /admin/leads includes latest CRM activity and earliest pending follow-up', async () => {
    const lead = await prisma.lead.findFirstOrThrow();
    const conversation = await prisma.conversation.create({
      data: { channel: 'test', externalUserId: 'lead-summary-without-activity', isCompleted: true, data: {} }
    });
    const leadWithoutActivity = await prisma.lead.create({
      data: {
        conversationId: conversation.id,
        name: 'No Activity Lead',
        organization: '',
        email: 'no-activity@test.com',
        mobile: '',
        city: '',
        preferredComm: '1',
        flowType: 'patent',
        answers: {}
      }
    });
    const leadWithoutActivityOrFollowUp = await prisma.lead.create({
      data: {
        conversationId: conversation.id,
        name: 'No Activity or Follow-up Lead',
        organization: '',
        email: 'no-activity-no-follow-up@test.com',
        mobile: '',
        city: '',
        preferredComm: '1',
        flowType: 'patent',
        answers: {}
      }
    });
    const timestamps = {
      olderActivity: new Date('2026-10-01T10:00:00.000Z'),
      newerActivity: new Date('2026-10-02T10:00:00.000Z'),
      earlyFollowUp: new Date('2026-10-03T10:00:00.000Z'),
      lateFollowUp: new Date('2026-10-04T10:00:00.000Z'),
      completedBeforePending: new Date('2026-10-02T10:00:00.000Z'),
      cancelledBeforePending: new Date('2026-10-02T11:00:00.000Z')
    };
    await prisma.activity.createMany({
      data: [
        { leadId: lead.id, type: 'NOTE_ADDED', description: 'Older activity', createdAt: timestamps.olderActivity },
        { leadId: lead.id, type: 'NOTE_EDITED', description: 'Latest activity', createdAt: timestamps.newerActivity }
      ]
    });
    await prisma.followUp.createMany({
      data: [
        { leadId: lead.id, scheduledAt: timestamps.earlyFollowUp, note: 'First pending follow-up', status: 'PENDING' },
        { leadId: lead.id, scheduledAt: timestamps.lateFollowUp, note: 'Second pending follow-up', status: 'PENDING' },
        { leadId: lead.id, scheduledAt: timestamps.completedBeforePending, note: 'Completed follow-up', status: 'COMPLETED' },
        { leadId: leadWithoutActivity.id, scheduledAt: timestamps.cancelledBeforePending, note: 'Cancelled follow-up', status: 'CANCELLED' }
      ]
    });

    const validCookie = await getAuthenticatedCookie();
    const response = await injectAdmin({
      method: 'GET',
      url: '/admin/leads?limit=100',
      headers: { cookie: validCookie }
    });
    assert.strictEqual(response.statusCode, 200);

    const leads = response.json().leads as Array<{
      id: string;
      lastActivityAt: string | null;
      nextFollowUpAt: string | null;
    }>;
    const leadSummary = leads.find(item => item.id === lead.id);
    const noActivitySummary = leads.find(item => item.id === leadWithoutActivity.id);
    const noRecordsSummary = leads.find(item => item.id === leadWithoutActivityOrFollowUp.id);
    assert.ok(leadSummary);
    assert.strictEqual(leadSummary.lastActivityAt, timestamps.newerActivity.toISOString());
    assert.strictEqual(leadSummary.nextFollowUpAt, timestamps.earlyFollowUp.toISOString());
    assert.ok(noActivitySummary);
    assert.strictEqual(noActivitySummary.lastActivityAt, null);
    assert.strictEqual(noActivitySummary.nextFollowUpAt, null);
    assert.ok(noRecordsSummary);
    assert.strictEqual(noRecordsSummary.lastActivityAt, null);
    assert.strictEqual(noRecordsSummary.nextFollowUpAt, null);

    const filteredFirstPage = await injectAdmin({
      method: 'GET',
      url: '/admin/leads?search=No%20Activity&flowType=patent&page=1&limit=1',
      headers: { cookie: validCookie }
    });
    assert.strictEqual(filteredFirstPage.statusCode, 200);
    const firstPage = filteredFirstPage.json();
    assert.strictEqual(firstPage.pagination.page, 1);
    assert.strictEqual(firstPage.pagination.limit, 1);
    assert.strictEqual(firstPage.pagination.total, 2);
    assert.strictEqual(firstPage.leads.length, 1);

    const filteredSecondPage = await injectAdmin({
      method: 'GET',
      url: '/admin/leads?search=No%20Activity&flowType=patent&page=2&limit=1',
      headers: { cookie: validCookie }
    });
    assert.strictEqual(filteredSecondPage.statusCode, 200);
    const secondPage = filteredSecondPage.json();
    assert.strictEqual(secondPage.pagination.page, 2);
    assert.strictEqual(secondPage.pagination.total, 2);
    assert.strictEqual(secondPage.leads.length, 1);
    assert.notStrictEqual(firstPage.leads[0].id, secondPage.leads[0].id);
  });

  test('5a. Completing a second enquiry preserves and exposes both Leads in CRM', async () => {
    const validCookie = await getAuthenticatedCookie();
    const userId = 'aud007-multiple-enquiries';
    const sendMessage = (message: string) =>
      conversationService.handleMessage('simulator', userId, message);

    await sendMessage('hi');
    for (const answer of [
      '1', // Patent
      '1', // Pharmaceutical
      '2', // Research is ongoing
      '3', // Provisional Patent Application
      'First enquiry invention details',
      'First Enquiry Customer',
      'First Enquiry Organization',
      'first-enquiry@example.com',
      'First Enquiry City',
      '3' // Email
    ]) {
      await sendMessage(answer);
    }

    const firstConversation = await prisma.conversation.findUniqueOrThrow({
      where: {
        channel_externalUserId: { channel: 'simulator', externalUserId: userId }
      }
    });
    assert.strictEqual(firstConversation.isCompleted, true);
    const firstLead = await prisma.lead.findFirstOrThrow({
      where: { conversationId: firstConversation.id }
    });
    const firstLeadSnapshot = structuredClone(firstLead);
    assert.strictEqual(firstLead.flowType, 'patent');
    assert.strictEqual((firstLead.answers as Record<string, unknown>).patent_desc, 'First enquiry invention details');
    assert.strictEqual((firstLead.answers as Record<string, unknown>).shared_name, 'First Enquiry Customer');
    assert.strictEqual(await prisma.lead.count({ where: { conversationId: firstConversation.id } }), 1);

    assert.ok((await sendMessage('BACK')).includes('Would you like to create a new enquiry?'));
    assert.ok((await sendMessage('1')).includes('Q1. What type of IP protection are you looking for?'));
    for (const answer of [
      '2', // Trademark
      '4', // Logo
      'Second enquiry product details',
      '2', // Proposed to be used
      '3', // Trademark Application Filing
      'Class 42',
      'Second Enquiry Customer',
      'Second Enquiry Organization',
      'second-enquiry@example.com',
      'Second Enquiry City',
      '1' // WhatsApp
    ]) {
      await sendMessage(answer);
    }

    const completedConversation = await prisma.conversation.findUniqueOrThrow({
      where: { id: firstConversation.id },
      include: { leads: true }
    });
    assert.strictEqual(completedConversation.isCompleted, true);
    assert.strictEqual(completedConversation.leads.length, 2);

    const secondLead = completedConversation.leads.find(lead => lead.email === 'second-enquiry@example.com');
    assert.ok(secondLead, 'the second questionnaire completion creates Lead 2');
    assert.notStrictEqual(secondLead.id, firstLead.id);
    assert.strictEqual(secondLead.conversationId, firstLead.conversationId);
    assert.strictEqual(secondLead.flowType, 'trademark');
    assert.strictEqual(secondLead.name, 'Second Enquiry Customer');
    assert.strictEqual(secondLead.organization, 'Second Enquiry Organization');
    const unchangedFirstLead = await prisma.lead.findUniqueOrThrow({ where: { id: firstLead.id } });
    assert.deepStrictEqual(unchangedFirstLead, firstLeadSnapshot);
    assert.strictEqual((firstLead.answers as Record<string, unknown>).patent_desc, 'First enquiry invention details');
    assert.strictEqual((secondLead.answers as Record<string, unknown>).trademark_desc, 'Second enquiry product details');
    assert.strictEqual((secondLead.answers as Record<string, unknown>).trademark_class, 'Class 42');
    assert.strictEqual((secondLead.answers as Record<string, unknown>).patent_desc, undefined);

    const listResponse = await injectAdmin({
      method: 'GET',
      url: '/admin/leads?limit=100',
      headers: { cookie: validCookie }
    });
    assert.strictEqual(listResponse.statusCode, 200);
    const listedLeads = listResponse.json().leads as Array<{ id: string }>;
    assert.ok(listedLeads.some(lead => lead.id === firstLead.id));
    assert.ok(listedLeads.some(lead => lead.id === secondLead.id));

    for (const [leadId, otherLeadId] of [[firstLead.id, secondLead.id], [secondLead.id, firstLead.id]]) {
      const detailResponse = await injectAdmin({
        method: 'GET',
        url: `/admin/leads/${leadId}`,
        headers: { cookie: validCookie }
      });
      assert.strictEqual(detailResponse.statusCode, 200);
      const detail = detailResponse.json().lead;
      assert.strictEqual(detail.id, leadId);
      assert.ok(detail.otherEnquiries.some((other: { id: string }) => other.id === otherLeadId));
    }
  });

  test('6. POST /admin/logout revokes the session and clears the cookie', async () => {
    const loginRes = await injectAdmin({
      method: 'POST',
      url: '/admin/login',
      payload: { username: 'admin_test', password: 'password123' }
    });
    const validCookie = `auth_token=${loginRes.cookies.find((c: any) => c.name === 'auth_token').value}`;

    const activeSession = await injectAdmin({
      method: 'GET',
      url: '/admin/session',
      headers: { cookie: validCookie }
    });
    assert.strictEqual(activeSession.statusCode, 200);

    const logoutRes = await injectAdmin({
      method: 'POST',
      url: '/admin/logout',
      headers: { cookie: validCookie }
    });

    assert.strictEqual(logoutRes.statusCode, 200);
    const sessionId = authService.verifyToken(validCookie.slice('auth_token='.length), true).sid as string;
    const endedSession = await prisma.adminSession.findUniqueOrThrow({ where: { id: sessionId } });
    assert.strictEqual(endedSession.endReason, 'LOGOUT');
    assert.strictEqual(
      (await prisma.adminSessionActivity.findFirstOrThrow({ where: { sessionId } })).event,
      'LOGOUT'
    );

    // Fastify clearCookie sends Max-Age=0
    const authCookie = logoutRes.cookies.find((c: any) => c.name === 'auth_token');
    assert.ok(authCookie.maxAge === 0 || authCookie.value === '');

    const replayedToken = await injectAdmin({
      method: 'GET',
      url: '/admin/leads',
      headers: { cookie: validCookie }
    });
    assert.strictEqual(replayedToken.statusCode, 401);
  });

  test('6b. POST /admin/logout without auth still returns 200 (idempotent)', async () => {
    const logoutRes = await injectAdmin({
      method: 'POST',
      url: '/admin/logout'
    });
    assert.strictEqual(logoutRes.statusCode, 200);
    assert.deepStrictEqual(JSON.parse(logoutRes.payload), { success: true });
  });

  test('6c. GET /admin/stats without auth returns 401', async () => {
    const res = await injectAdmin({
      method: 'GET',
      url: '/admin/stats'
    });
    assert.strictEqual(res.statusCode, 401);
  });

  test('6d. GET /admin/stats aggregates all Leads by status and flow type independently of pagination', async () => {
    const conversation = await prisma.conversation.findFirstOrThrow({
      where: { externalUserId: 'user1' }
    });
    const statuses = ['NEW', 'CONTACTED', 'QUALIFIED', 'IN_PROGRESS'] as const;
    const flowTypes = ['patent', 'trademark', 'design'] as const;
    const rows = Array.from({ length: 105 }, (_, index) => ({
      conversationId: conversation.id,
      name: `Lead ${index}`,
      organization: 'Aggregate Test',
      email: `aggregate-${index}@test.com`,
      mobile: '1234',
      city: 'NY',
      preferredComm: '1',
      flowType: flowTypes[index % flowTypes.length],
      status: statuses[index % statuses.length],
      answers: {}
    }));
    await prisma.lead.createMany({ data: rows });

    const cookie = await getAuthenticatedCookie();
    const [statsResponse, pageResponse] = await Promise.all([
      injectAdmin({
        method: 'GET',
        url: '/admin/stats',
        headers: { cookie }
      }),
      injectAdmin({
        method: 'GET',
        url: '/admin/leads?page=1&limit=100',
        headers: { cookie }
      })
    ]);

    assert.strictEqual(statsResponse.statusCode, 200);
    assert.strictEqual(pageResponse.statusCode, 200);
    const stats = JSON.parse(statsResponse.payload);
    const page = JSON.parse(pageResponse.payload);
    assert.strictEqual(stats.totalLeads, 106);
    assert.strictEqual(page.leads.length, 100);
    assert.strictEqual(page.pagination.total, 106);
    assert.strictEqual(await prisma.lead.count({ where: { conversationId: conversation.id } }), 106);

    const expectedByStatus: Record<string, number> = { NEW: 1 };
    const expectedByFlowType: Record<string, number> = { patent: 1 };
    for (const row of rows) {
      expectedByStatus[row.status] = (expectedByStatus[row.status] ?? 0) + 1;
      expectedByFlowType[row.flowType] = (expectedByFlowType[row.flowType] ?? 0) + 1;
    }
    assert.deepStrictEqual(stats.byStatus, expectedByStatus);
    assert.deepStrictEqual(stats.byFlowType, expectedByFlowType);
    assert.strictEqual(Object.values(stats.byStatus).reduce<number>((sum, count) => sum + Number(count), 0), 106);
    assert.strictEqual(Object.values(stats.byFlowType).reduce<number>((sum, count) => sum + Number(count), 0), 106);
  });

  test('6e. GET /admin/stats applies date bounds and defaults to all Leads', async () => {
    const conversation = await prisma.conversation.findFirstOrThrow({
      where: { externalUserId: 'user1' }
    });
    const now = Date.now();
    await prisma.lead.createMany({
      data: [
        {
          conversationId: conversation.id,
          name: 'Older Lead',
          organization: 'Date Test',
          email: 'older@test.com',
          mobile: '1234',
          city: 'NY',
          preferredComm: '1',
          flowType: 'patent',
          status: 'NEW',
          answers: {},
          createdAt: new Date(now - 3 * 24 * 60 * 60 * 1000)
        },
        {
          conversationId: conversation.id,
          name: 'In Range Lead',
          organization: 'Date Test',
          email: 'in-range@test.com',
          mobile: '1234',
          city: 'NY',
          preferredComm: '1',
          flowType: 'trademark',
          status: 'CONTACTED',
          answers: {},
          createdAt: new Date(now - 36 * 60 * 60 * 1000)
        },
        {
          conversationId: conversation.id,
          name: 'Newer Lead',
          organization: 'Date Test',
          email: 'newer@test.com',
          mobile: '1234',
          city: 'NY',
          preferredComm: '1',
          flowType: 'design',
          status: 'QUALIFIED',
          answers: {},
          createdAt: new Date(now - 12 * 60 * 60 * 1000)
        }
      ]
    });

    const cookie = await getAuthenticatedCookie();
    const [allTimeResponse, rangedResponse, rangedLeadsResponse] = await Promise.all([
      injectAdmin({
        method: 'GET',
        url: '/admin/stats',
        headers: { cookie }
      }),
      injectAdmin({
        method: 'GET',
        url: `/admin/stats?dateFrom=${encodeURIComponent(new Date(now - 2 * 24 * 60 * 60 * 1000).toISOString())}&dateTo=${encodeURIComponent(new Date(now - 24 * 60 * 60 * 1000).toISOString())}`,
        headers: { cookie }
      }),
      injectAdmin({
        method: 'GET',
        url: `/admin/leads?page=1&limit=5&dateFrom=${encodeURIComponent(new Date(now - 2 * 24 * 60 * 60 * 1000).toISOString())}&dateTo=${encodeURIComponent(new Date(now - 24 * 60 * 60 * 1000).toISOString())}`,
        headers: { cookie }
      })
    ]);

    assert.strictEqual(allTimeResponse.statusCode, 200);
    assert.strictEqual(rangedResponse.statusCode, 200);
    assert.strictEqual(rangedLeadsResponse.statusCode, 200);
    const allTime = JSON.parse(allTimeResponse.payload);
    const ranged = JSON.parse(rangedResponse.payload);
    const rangedLeads = JSON.parse(rangedLeadsResponse.payload);
    assert.strictEqual(allTime.totalLeads, 4);
    assert.strictEqual(ranged.totalLeads, 1);
    assert.deepStrictEqual(ranged.byStatus, { CONTACTED: 1 });
    assert.deepStrictEqual(ranged.byFlowType, { trademark: 1 });
    assert.strictEqual(rangedLeads.pagination.total, 1);
    assert.strictEqual(rangedLeads.leads[0].email, 'in-range@test.com');
  });

  test('6f. GET /admin/stats rejects invalid and reversed date bounds', async () => {
    const cookie = await getAuthenticatedCookie();
    const from = new Date('2026-10-08T00:00:00.000Z').toISOString();
    const to = new Date('2026-10-07T00:00:00.000Z').toISOString();
    const invalidUrls = [
      '/admin/stats?dateFrom=not-a-date',
      '/admin/stats?dateFrom=2026-02-30',
      '/admin/stats?dateTo=not-a-date',
      `/admin/stats?dateFrom=${encodeURIComponent(from)}&dateTo=${encodeURIComponent(to)}`
    ];

    for (const url of invalidUrls) {
      const response = await injectAdmin({
        method: 'GET',
        url,
        headers: { cookie }
      });
      assert.strictEqual(response.statusCode, 400, url);
    }
  });

  test('6g. GET /admin/conversations filters incomplete conversations by updatedAt and leaves omitted bounds unfiltered', async () => {
    const dateFrom = new Date('2026-10-05T00:00:00.000Z');
    const dateTo = new Date('2026-10-07T00:00:00.000Z');
    const records = [
      { externalUserId: 'updated-at-from', updatedAt: dateFrom },
      { externalUserId: 'updated-in-range', updatedAt: new Date('2026-10-06T12:00:00.000Z') },
      { externalUserId: 'updated-before', updatedAt: new Date('2026-10-04T23:59:59.999Z') },
      { externalUserId: 'updated-at-to', updatedAt: dateTo }
    ];
    for (const record of records) {
      await prisma.conversation.create({
        data: {
          channel: 'test',
          externalUserId: record.externalUserId,
          isCompleted: false,
          data: {},
          createdAt: new Date('2026-01-01T00:00:00.000Z'),
          updatedAt: record.updatedAt
        }
      });
    }

    const cookie = await getAuthenticatedCookie();
    const [allTimeResponse, rangedResponse] = await Promise.all([
      injectAdmin({ method: 'GET', url: '/admin/conversations', headers: { cookie } }),
      injectAdmin({
        method: 'GET',
        url: `/admin/conversations?dateFrom=${encodeURIComponent(dateFrom.toISOString())}&dateTo=${encodeURIComponent(dateTo.toISOString())}`,
        headers: { cookie }
      })
    ]);
    assert.strictEqual(allTimeResponse.statusCode, 200);
    assert.strictEqual(rangedResponse.statusCode, 200);
    const allTime = JSON.parse(allTimeResponse.payload).conversations;
    const ranged = JSON.parse(rangedResponse.payload).conversations;
    assert.strictEqual(allTime.length, 4);
    assert.deepStrictEqual(
      ranged.map((conversation: { externalUserId: string }) => conversation.externalUserId).sort(),
      ['updated-at-from', 'updated-in-range']
    );
  });

  test('6h. GET /admin/follow-ups filters by scheduledAt and leaves omitted bounds unfiltered', async () => {
    const lead = await prisma.lead.findFirstOrThrow();
    const dateFrom = new Date('2026-10-05T00:00:00.000Z');
    const dateTo = new Date('2026-10-07T00:00:00.000Z');
    const records = [
      { note: 'scheduled at lower boundary', scheduledAt: dateFrom },
      { note: 'scheduled in range', scheduledAt: new Date('2026-10-06T12:00:00.000Z') },
      { note: 'scheduled before range', scheduledAt: new Date('2026-10-04T23:59:59.999Z') },
      { note: 'scheduled at upper boundary', scheduledAt: dateTo }
    ];
    await prisma.followUp.createMany({
      data: records.map(record => ({ ...record, leadId: lead.id }))
    });

    const cookie = await getAuthenticatedCookie();
    const [allTimeResponse, rangedResponse] = await Promise.all([
      injectAdmin({ method: 'GET', url: '/admin/follow-ups', headers: { cookie } }),
      injectAdmin({
        method: 'GET',
        url: `/admin/follow-ups?dateFrom=${encodeURIComponent(dateFrom.toISOString())}&dateTo=${encodeURIComponent(dateTo.toISOString())}`,
        headers: { cookie }
      })
    ]);
    assert.strictEqual(allTimeResponse.statusCode, 200);
    assert.strictEqual(rangedResponse.statusCode, 200);
    const allTime = JSON.parse(allTimeResponse.payload).followUps;
    const ranged = JSON.parse(rangedResponse.payload).followUps;
    assert.strictEqual(allTime.length, 4);
    assert.deepStrictEqual(
      ranged.map((followUp: { note: string }) => followUp.note).sort(),
      ['scheduled at lower boundary', 'scheduled in range']
    );
  });

  test('6i. GET /admin/conversations and /admin/follow-ups reject invalid and reversed date bounds', async () => {
    const cookie = await getAuthenticatedCookie();
    const invalidDateQueries = [
      'dateFrom=invalid',
      'dateTo=invalid',
      'dateFrom=2026-10-08T00%3A00%3A00.000Z&dateTo=2026-10-07T00%3A00%3A00.000Z'
    ];

    for (const path of ['/admin/conversations', '/admin/follow-ups']) {
      for (const query of invalidDateQueries) {
        const response = await injectAdmin({
          method: 'GET',
          url: `${path}?${query}`,
          headers: { cookie }
        });
        assert.strictEqual(response.statusCode, 400, `${path}?${query}`);
      }
    }
  });

  test('7. Lead status is protected, validated, persisted, and returned', async () => {
    const loginRes = await injectAdmin({
      method: 'POST',
      url: '/admin/login',
      payload: { username: 'admin_test', password: 'password123' }
    });
    const validCookie = `auth_token=${loginRes.cookies.find((c: any) => c.name === 'auth_token').value}`;
    const lead = await prisma.lead.findFirstOrThrow();

    const unauthenticated = await injectAdmin({
      method: 'PATCH',
      url: `/admin/leads/${lead.id}/status`,
      payload: { status: 'CONTACTED' }
    });
    assert.strictEqual(unauthenticated.statusCode, 401);

    const contacted = await injectAdmin({
      method: 'PATCH',
      url: `/admin/leads/${lead.id}/status`,
      headers: { cookie: validCookie },
      payload: { status: 'CONTACTED' }
    });
    assert.strictEqual(contacted.statusCode, 200);
    assert.strictEqual(JSON.parse(contacted.payload).lead.status, 'CONTACTED');

    const qualified = await injectAdmin({
      method: 'PATCH',
      url: `/admin/leads/${lead.id}/status`,
      headers: { cookie: validCookie },
      payload: { status: 'QUALIFIED' }
    });
    assert.strictEqual(qualified.statusCode, 200);
    assert.strictEqual(JSON.parse(qualified.payload).lead.status, 'QUALIFIED');

    const invalid = await injectAdmin({
      method: 'PATCH',
      url: `/admin/leads/${lead.id}/status`,
      headers: { cookie: validCookie },
      payload: { status: 'invalid' }
    });
    assert.strictEqual(invalid.statusCode, 400);

    const malformed = await injectAdmin({
      method: 'PATCH',
      url: `/admin/leads/${lead.id}/status`,
      headers: { cookie: validCookie },
      payload: { status: 'CONTACTED', extra: true }
    });
    assert.strictEqual(malformed.statusCode, 400);

    const missing = await injectAdmin({
      method: 'PATCH',
      url: '/admin/leads/missing-lead/status',
      headers: { cookie: validCookie },
      payload: { status: 'CONTACTED' }
    });
    assert.strictEqual(missing.statusCode, 404);

    const persisted = await prisma.lead.findUnique({ where: { id: lead.id } });
    assert.strictEqual(persisted?.status, 'QUALIFIED');
    const statusActivities = await prisma.activity.findMany({ where: { leadId: lead.id } });
    assert.deepStrictEqual(statusActivities.map(activity => activity.description), ['Status changed to Contacted', 'Status changed to Qualified']);
  });

  test('8. Follow-ups support protected CRUD, filtering, and multiple records per Lead', async () => {
    const lead = await prisma.lead.findFirstOrThrow();
    const loginRes = await injectAdmin({
      method: 'POST',
      url: '/admin/login',
      payload: { username: 'admin_test', password: 'password123' }
    });
    const validCookie = `auth_token=${loginRes.cookies.find((c: any) => c.name === 'auth_token').value}`;
    const future = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
    const past = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();

    const unauthenticated = await injectAdmin({
      method: 'POST',
      url: '/admin/follow-ups',
      payload: { leadId: lead.id, scheduledAt: future, note: 'Call customer' }
    });
    assert.strictEqual(unauthenticated.statusCode, 401);

    const invalidLead = await injectAdmin({
      method: 'POST',
      url: '/admin/follow-ups',
      headers: { cookie: validCookie },
      payload: { leadId: 'missing-lead', scheduledAt: future, note: 'Call customer' }
    });
    assert.strictEqual(invalidLead.statusCode, 404);

    const invalidDate = await injectAdmin({
      method: 'POST',
      url: '/admin/follow-ups',
      headers: { cookie: validCookie },
      payload: { leadId: lead.id, scheduledAt: 'not-a-date', note: 'Call customer' }
    });
    assert.strictEqual(invalidDate.statusCode, 400);

    const missingNote = await injectAdmin({
      method: 'POST',
      url: '/admin/follow-ups',
      headers: { cookie: validCookie },
      payload: { leadId: lead.id, scheduledAt: future, note: ' ' }
    });
    assert.strictEqual(missingNote.statusCode, 400);

    const upcoming = await injectAdmin({
      method: 'POST',
      url: '/admin/follow-ups',
      headers: { cookie: validCookie },
      payload: { leadId: lead.id, scheduledAt: future, note: 'Call customer' }
    });
    assert.strictEqual(upcoming.statusCode, 201);
    const upcomingFollowUp = JSON.parse(upcoming.payload).followUp;
    assert.strictEqual(upcomingFollowUp.status, 'PENDING');

    const overdue = await injectAdmin({
      method: 'POST',
      url: '/admin/follow-ups',
      headers: { cookie: validCookie },
      payload: { leadId: lead.id, scheduledAt: past, note: 'Send proposal' }
    });
    assert.strictEqual(overdue.statusCode, 201);
    const overdueFollowUp = JSON.parse(overdue.payload).followUp;

    const unauthenticatedUpdate = await injectAdmin({
      method: 'PATCH',
      url: `/admin/follow-ups/${upcomingFollowUp.id}`,
      payload: { note: 'Unauthorized update' }
    });
    assert.strictEqual(unauthenticatedUpdate.statusCode, 401);
    const unauthenticatedComplete = await injectAdmin({
      method: 'POST',
      url: `/admin/follow-ups/${upcomingFollowUp.id}/complete`
    });
    assert.strictEqual(unauthenticatedComplete.statusCode, 401);
    const unauthenticatedCancel = await injectAdmin({
      method: 'POST',
      url: `/admin/follow-ups/${overdueFollowUp.id}/cancel`
    });
    assert.strictEqual(unauthenticatedCancel.statusCode, 401);

    const missingFollowUpId = '00000000-0000-4000-8000-000000000000';
    assert.strictEqual(await adminFollowUpService.setStatus(missingFollowUpId, 'COMPLETED'), null);
    assert.strictEqual(await adminFollowUpService.setStatus(missingFollowUpId, 'PENDING'), null);
    for (const id of ['not-a-uuid', missingFollowUpId]) {
      const missingUpdate = await injectAdmin({
        method: 'PATCH',
        url: `/admin/follow-ups/${id}`,
        headers: { cookie: validCookie },
        payload: { note: 'Missing follow-up' }
      });
      assert.strictEqual(missingUpdate.statusCode, 404);

      const missingComplete = await injectAdmin({
        method: 'POST',
        url: `/admin/follow-ups/${id}/complete`,
        headers: { cookie: validCookie }
      });
      assert.strictEqual(missingComplete.statusCode, 404);

      const missingCancel = await injectAdmin({
        method: 'POST',
        url: `/admin/follow-ups/${id}/cancel`,
        headers: { cookie: validCookie }
      });
      assert.strictEqual(missingCancel.statusCode, 404);
    }

    const list = await injectAdmin({
      method: 'GET',
      url: '/admin/follow-ups',
      headers: { cookie: validCookie }
    });
    assert.strictEqual(list.statusCode, 200);
    assert.strictEqual(JSON.parse(list.payload).followUps.length, 2);

    const upcomingList = await injectAdmin({
      method: 'GET',
      url: '/admin/follow-ups?filter=upcoming',
      headers: { cookie: validCookie }
    });
    assert.deepStrictEqual(JSON.parse(upcomingList.payload).followUps.map((item: any) => item.id), [upcomingFollowUp.id]);

    const overdueList = await injectAdmin({
      method: 'GET',
      url: '/admin/follow-ups?filter=overdue',
      headers: { cookie: validCookie }
    });
    assert.deepStrictEqual(JSON.parse(overdueList.payload).followUps.map((item: any) => item.id), [overdueFollowUp.id]);

    const filtered = await injectAdmin({
      method: 'GET',
      url: `/admin/follow-ups?leadId=${lead.id}`,
      headers: { cookie: validCookie }
    });
    assert.strictEqual(JSON.parse(filtered.payload).followUps.length, 2);

    const rescheduled = await injectAdmin({
      method: 'PATCH',
      url: `/admin/follow-ups/${overdueFollowUp.id}`,
      headers: { cookie: validCookie },
      payload: { scheduledAt: future, note: 'Send revised proposal' }
    });
    assert.strictEqual(rescheduled.statusCode, 200);
    const rescheduledFollowUp = JSON.parse(rescheduled.payload).followUp;
    assert.strictEqual(rescheduledFollowUp.note, 'Send revised proposal');
    assert.strictEqual(new Date(rescheduledFollowUp.scheduledAt).toISOString(), future);
    const persistedReschedule = await prisma.followUp.findUniqueOrThrow({
      where: { id: overdueFollowUp.id }
    });
    assert.strictEqual(persistedReschedule.scheduledAt.toISOString(), future);
    const rescheduledActivity = await prisma.activity.findFirst({
      where: { leadId: lead.id, type: 'FOLLOW_UP_RESCHEDULED' },
      orderBy: { createdAt: 'desc' }
    });
    assert.ok(rescheduledActivity?.description.includes('note changed'));

    const completed = await injectAdmin({
      method: 'POST',
      url: `/admin/follow-ups/${upcomingFollowUp.id}/complete`,
      headers: { cookie: validCookie }
    });
    assert.strictEqual(completed.statusCode, 200);
    assert.strictEqual(JSON.parse(completed.payload).followUp.status, 'COMPLETED');
    assert.ok(JSON.parse(completed.payload).followUp.completedAt);

    const cancelled = await injectAdmin({
      method: 'POST',
      url: `/admin/follow-ups/${overdueFollowUp.id}/cancel`,
      headers: { cookie: validCookie }
    });
    assert.strictEqual(cancelled.statusCode, 200);
    assert.strictEqual(JSON.parse(cancelled.payload).followUp.status, 'CANCELLED');

    const completedToCancelled = await injectAdmin({
      method: 'POST',
      url: `/admin/follow-ups/${upcomingFollowUp.id}/cancel`,
      headers: { cookie: validCookie }
    });
    assert.strictEqual(completedToCancelled.statusCode, 409);
    assert.deepStrictEqual(JSON.parse(completedToCancelled.payload), {
      error: 'Follow-up status transition is not allowed'
    });

    const cancelledToCompleted = await injectAdmin({
      method: 'POST',
      url: `/admin/follow-ups/${overdueFollowUp.id}/complete`,
      headers: { cookie: validCookie }
    });
    assert.strictEqual(cancelledToCompleted.statusCode, 409);
    assert.deepStrictEqual(JSON.parse(cancelledToCompleted.payload), {
      error: 'Follow-up status transition is not allowed'
    });

    for (const id of [upcomingFollowUp.id, overdueFollowUp.id]) {
      await assert.rejects(
        adminFollowUpService.setStatus(id, 'PENDING'),
        (error: unknown) => error instanceof FollowUpStatusConflictError
      );
    }

    const completedList = await injectAdmin({
      method: 'GET',
      url: '/admin/follow-ups?filter=completed',
      headers: { cookie: validCookie }
    });
    assert.strictEqual(JSON.parse(completedList.payload).followUps.length, 1);

    const persisted = await prisma.followUp.findMany({ where: { leadId: lead.id } });
    assert.strictEqual(persisted.length, 2);
    assert.strictEqual((await prisma.followUp.findUnique({ where: { id: upcomingFollowUp.id } }))?.status, 'COMPLETED');
    assert.strictEqual((await prisma.followUp.findUnique({ where: { id: overdueFollowUp.id } }))?.status, 'CANCELLED');
    assert.strictEqual((await prisma.lead.findUnique({ where: { id: lead.id } }))?.status, 'NEW');
    const followUpActivities = await prisma.activity.findMany({ where: { leadId: lead.id }, orderBy: { createdAt: 'asc' } });
    assert.deepStrictEqual(followUpActivities.map(activity => activity.type), [
      'FOLLOW_UP_CREATED',
      'FOLLOW_UP_CREATED',
      'FOLLOW_UP_RESCHEDULED',
      'FOLLOW_UP_COMPLETED',
      'FOLLOW_UP_CANCELLED'
    ]);
  });

  test('8a. Concurrent Follow-up terminal transitions allow one winner and create one activity', async () => {
    const lead = await prisma.lead.findFirstOrThrow();
    const validCookie = await getAuthenticatedCookie();
    const created = await injectAdmin({
      method: 'POST',
      url: '/admin/follow-ups',
      headers: { cookie: validCookie },
      payload: {
        leadId: lead.id,
        scheduledAt: new Date(Date.now() + 60_000).toISOString(),
        note: 'Concurrent transition test'
      }
    });
    assert.strictEqual(created.statusCode, 201);
    const followUpId = JSON.parse(created.payload).followUp.id;
    const transitionActivityTypes = ['FOLLOW_UP_COMPLETED', 'FOLLOW_UP_CANCELLED'] as const;
    const activityCountBefore = await prisma.activity.count({
      where: { leadId: lead.id, type: { in: transitionActivityTypes } }
    });

    const [completed, cancelled] = await Promise.all([
      injectAdmin({
        method: 'POST',
        url: `/admin/follow-ups/${followUpId}/complete`,
        headers: { cookie: validCookie }
      }),
      injectAdmin({
        method: 'POST',
        url: `/admin/follow-ups/${followUpId}/cancel`,
        headers: { cookie: validCookie }
      })
    ]);
    assert.deepStrictEqual([completed.statusCode, cancelled.statusCode].sort(), [200, 409]);

    const finalFollowUp = await prisma.followUp.findUniqueOrThrow({ where: { id: followUpId } });
    assert.ok(finalFollowUp.status === 'COMPLETED' || finalFollowUp.status === 'CANCELLED');
    const transitionActivities = await prisma.activity.findMany({
      where: { leadId: lead.id, type: { in: transitionActivityTypes } }
    });
    assert.strictEqual(transitionActivities.length, activityCountBefore + 1);
    assert.strictEqual(
      transitionActivities[0].type,
      finalFollowUp.status === 'COMPLETED' ? 'FOLLOW_UP_COMPLETED' : 'FOLLOW_UP_CANCELLED'
    );
    assert.strictEqual(
      await prisma.activity.count({
        where: { leadId: lead.id, type: { in: transitionActivityTypes } }
      }),
      activityCountBefore + 1
    );
  });

  test('9. Internal notes are protected, persistent, editable, deletable, and audited', async () => {
    const lead = await prisma.lead.findFirstOrThrow();
    const loginRes = await injectAdmin({
      method: 'POST',
      url: '/admin/login',
      payload: { username: 'admin_test', password: 'password123' }
    });
    const validCookie = `auth_token=${loginRes.cookies.find((c: any) => c.name === 'auth_token').value}`;

    const unauthenticated = await injectAdmin({
      method: 'GET',
      url: `/admin/leads/${lead.id}/notes`
    });
    assert.strictEqual(unauthenticated.statusCode, 401);

    const invalidLead = await injectAdmin({
      method: 'POST',
      url: '/admin/leads/missing-lead/notes',
      headers: { cookie: validCookie },
      payload: { content: 'Private note' }
    });
    assert.strictEqual(invalidLead.statusCode, 404);

    const empty = await injectAdmin({
      method: 'POST',
      url: `/admin/leads/${lead.id}/notes`,
      headers: { cookie: validCookie },
      payload: { content: '   ' }
    });
    assert.strictEqual(empty.statusCode, 400);

    const created = await injectAdmin({
      method: 'POST',
      url: `/admin/leads/${lead.id}/notes`,
      headers: { cookie: validCookie },
      payload: { content: 'Call after the proposal review' }
    });
    assert.strictEqual(created.statusCode, 201);
    const noteId = JSON.parse(created.payload).note.id;

    const listed = await injectAdmin({
      method: 'GET',
      url: `/admin/leads/${lead.id}/notes`,
      headers: { cookie: validCookie }
    });
    assert.strictEqual(listed.statusCode, 200);
    assert.strictEqual(JSON.parse(listed.payload).notes[0].content, 'Call after the proposal review');

    const edited = await injectAdmin({
      method: 'PATCH',
      url: `/admin/notes/${noteId}`,
      headers: { cookie: validCookie },
      payload: { content: 'Call after the revised proposal review' }
    });
    assert.strictEqual(edited.statusCode, 200);
    assert.strictEqual(JSON.parse(edited.payload).note.content, 'Call after the revised proposal review');

    const missingNote = await injectAdmin({
      method: 'PATCH',
      url: '/admin/notes/missing-note',
      headers: { cookie: validCookie },
      payload: { content: 'Updated' }
    });
    assert.strictEqual(missingNote.statusCode, 404);

    const deleted = await injectAdmin({
      method: 'DELETE',
      url: `/admin/notes/${noteId}`,
      headers: { cookie: validCookie }
    });
    assert.strictEqual(deleted.statusCode, 200);

    const notes = await prisma.internalNote.findMany({ where: { leadId: lead.id } });
    assert.strictEqual(notes.length, 0);
    const activities = await prisma.activity.findMany({ where: { leadId: lead.id }, orderBy: { createdAt: 'asc' } });
    assert.deepStrictEqual(activities.slice(-3).map(activity => activity.type), ['NOTE_ADDED', 'NOTE_EDITED', 'NOTE_DELETED']);

    const activityResponse = await injectAdmin({
      method: 'GET',
      url: `/admin/leads/${lead.id}/activity`,
      headers: { cookie: validCookie }
    });
    assert.strictEqual(activityResponse.statusCode, 200);
    assert.ok(JSON.parse(activityResponse.payload).activities.length >= 3);
  });
});
