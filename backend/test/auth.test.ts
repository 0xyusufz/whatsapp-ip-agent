import test from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import { AccountRole, PrismaClient } from '@prisma/client';
import { env } from '../src/config/env';
import { AuthService, type LoginAccount } from '../src/services/authService';
import { normalizeUsername, validateAccountPassword } from '../src/services/accountService';

const credentials: LoginAccount = {
  id: 'account-id',
  username: 'admin_test',
  passwordHash: bcrypt.hashSync('password123', 10),
  role: AccountRole.ADMIN,
  enabled: true
};

test.describe('Auth Service', () => {
  test('validates a database account with case-insensitive username input', async () => {
    let lookupUsername = '';
    const service = new AuthService(async (username) => {
      lookupUsername = username;
      return credentials;
    });

    const result = await service.validateLogin(' Admin_Test ', 'password123');

    assert.strictEqual(lookupUsername, 'admin_test');
    assert.deepStrictEqual(result?.account, {
      id: credentials.id,
      username: credentials.username,
      role: AccountRole.ADMIN
    });
  });

  test('rejects invalid password, unknown username, and disabled account', async () => {
    const service = new AuthService(async (username) =>
      username === credentials.username ? credentials : null
    );

    assert.strictEqual(await service.validateLogin('admin_test', 'wrongpassword'), null);
    assert.strictEqual(await service.validateLogin('wronguser', 'password123'), null);
    assert.strictEqual(
      await new AuthService(async () => ({ ...credentials, enabled: false }))
        .validateLogin('admin_test', 'password123'),
      null
    );
  });

  test('creating a session locks one account, revokes only its active sessions, then creates the replacement', async (t) => {
    const calls: Array<{ operation: string; accountId?: string }> = [];
    let previousRevoked = false;
    const transaction = {
      $queryRaw: async (query: TemplateStringsArray, ...values: unknown[]) => {
        calls.push({ operation: 'lock-account', accountId: String(values[0]) });
        assert.match(query.join('?'), /FOR UPDATE/);
        return [];
      },
      adminAccount: {
        findUnique: async ({ where }: { where: { id: string } }) => {
          calls.push({ operation: 'read-account', accountId: where.id });
          return { enabled: true, passwordHash: credentials.passwordHash };
        }
      },
      adminSession: {
        findMany: async ({ where }: { where: { accountId: string; revokedAt: null } }) => {
          calls.push({ operation: 'find-account-sessions', accountId: where.accountId });
          assert.strictEqual(where.revokedAt, null);
          return [{ id: 'previous-session' }];
        },
        findUnique: async ({ where }: { where: { id: string } }) => {
          calls.push({ operation: 'read-session', accountId: where.id });
          return {
            id: where.id,
            accountId: credentials.id,
            expiresAt: new Date(Date.now() + 60_000),
            revokedAt: previousRevoked ? new Date() : null
          };
        },
        updateMany: async ({ where, data }: {
          where: { id: string; revokedAt: null };
          data: { revokedAt: Date; endReason: string };
        }) => {
          calls.push({ operation: 'revoke-session', accountId: where.id });
          assert.strictEqual(where.revokedAt, null);
          assert.strictEqual(data.endReason, 'REPLACED');
          previousRevoked = true;
          return { count: 1 };
        },
        create: async ({ data }: { data: { accountId: string; expiresAt: Date } }) => {
          calls.push({ operation: 'create-session', accountId: data.accountId });
          return { id: 'new-session', ...data };
        }
      },
      adminSessionActivity: {
        create: async ({ data }: { data: { accountId: string; sessionId: string; event: string } }) => {
          calls.push({ operation: `activity-${data.event}`, accountId: data.sessionId });
          return data;
        }
      }
    };
    type MockTransaction = typeof transaction;
    t.mock.method(PrismaClient.prototype, '$transaction', async (
      operation: (transaction: MockTransaction) => Promise<unknown>,
      options?: { isolationLevel?: string }
    ) => {
      assert.strictEqual(options?.isolationLevel, 'ReadCommitted');
      return operation(transaction);
    });

    const service = new AuthService(async () => credentials);
    const token = await service.createSession(credentials.id, credentials.passwordHash);

    assert.ok(token);
    assert.strictEqual(service.verifyToken(token).sid, 'new-session');
    assert.deepStrictEqual(calls, [
      { operation: 'lock-account', accountId: credentials.id },
      { operation: 'read-account', accountId: credentials.id },
      { operation: 'find-account-sessions', accountId: credentials.id },
      { operation: 'read-session', accountId: 'previous-session' },
      { operation: 'revoke-session', accountId: 'previous-session' },
      { operation: 'activity-REPLACED', accountId: 'previous-session' },
      { operation: 'create-session', accountId: credentials.id },
      { operation: 'activity-LOGIN', accountId: 'new-session' }
    ]);
  });

  test('does not revoke or create sessions if the account is disabled or password changed', async (t) => {
    const calls: string[] = [];
    const transaction = {
      $queryRaw: async () => [],
      adminAccount: {
        findUnique: async () => ({ enabled: false, passwordHash: credentials.passwordHash })
      },
      adminSession: {
        findMany: async () => { calls.push('find'); return []; },
        create: async () => { calls.push('create'); return { id: 'unexpected' }; }
      }
    };
    type MockTransaction = typeof transaction;
    t.mock.method(PrismaClient.prototype, '$transaction', async (
      operation: (transaction: MockTransaction) => Promise<unknown>
    ) => operation(transaction));

    const service = new AuthService(async () => credentials);
    assert.strictEqual(await service.createSession(credentials.id, credentials.passwordHash), null);
    assert.deepStrictEqual(calls, []);
  });

  test('failed login activity writes roll back session creation', async (t) => {
    const expiresAt = new Date(Date.now() + 60_000);
    const state = {
      sessions: [{ id: 'previous-session', accountId: credentials.id, expiresAt, revokedAt: null as Date | null }],
      activities: [] as Array<{ sessionId: string; event: string }>
    };
    const transaction = {
      $queryRaw: async () => [],
      adminAccount: {
        findUnique: async () => ({ enabled: true, passwordHash: credentials.passwordHash })
      },
      adminSession: {
        findMany: async () => state.sessions.filter((session) => !session.revokedAt),
        findUnique: async ({ where }: { where: { id: string } }) =>
          state.sessions.find((session) => session.id === where.id) ?? null,
        updateMany: async ({ where, data }: {
          where: { id: string; revokedAt: null };
          data: { revokedAt: Date };
        }) => {
          const session = state.sessions.find((candidate) =>
            candidate.id === where.id && candidate.revokedAt === null
          );
          if (!session) return { count: 0 };
          session.revokedAt = data.revokedAt;
          return { count: 1 };
        },
        create: async ({ data }: { data: { accountId: string; expiresAt: Date } }) => {
          const session = { id: 'new-session', ...data, revokedAt: null };
          state.sessions.push(session);
          return session;
        }
      },
      adminSessionActivity: {
        create: async ({ data }: { data: { sessionId: string; event: string } }) => {
          if (data.event === 'LOGIN') throw new Error('audit write failed');
          state.activities.push(data);
          return data;
        }
      }
    };
    type MockTransaction = typeof transaction;
    t.mock.method(PrismaClient.prototype, '$transaction', async (
      operation: (transaction: MockTransaction) => Promise<unknown>
    ) => {
      const originalSessions = structuredClone(state.sessions);
      const originalActivities = structuredClone(state.activities);
      try {
        return await operation(transaction);
      } catch (error) {
        state.sessions.splice(0, state.sessions.length, ...originalSessions);
        state.activities.splice(0, state.activities.length, ...originalActivities);
        throw error;
      }
    });

    const service = new AuthService(async () => credentials);
    await assert.rejects(service.createSession(credentials.id, credentials.passwordHash), /audit write failed/);
    assert.deepStrictEqual(state.sessions, [{
      id: 'previous-session',
      accountId: credentials.id,
      expiresAt,
      revokedAt: null
    }]);
    assert.deepStrictEqual(state.activities, []);
  });

  test('rejects malformed usernames and enforces account password length', () => {
    assert.throws(() => normalizeUsername(''), /Username must be/);
    assert.throws(() => normalizeUsername('bad\u0000username'), /Username must be/);
    assert.strictEqual(normalizeUsername('  Client.One  '), 'client.one');
    assert.strictEqual(normalizeUsername('Client Name'), 'client name');
    assert.throws(() => validateAccountPassword('short'), /Password must be/);
    assert.throws(() => validateAccountPassword('x'.repeat(73)), /Password must be/);
    assert.throws(() => validateAccountPassword('é'.repeat(37)), /Password must be/);
    assert.doesNotThrow(() => validateAccountPassword('correct horse battery staple'));
    assert.doesNotThrow(() => validateAccountPassword('é'.repeat(36)));
  });

  test('JWT is bound to the account and session but carries no role claim', () => {
    const originalTtl = env.ADMIN_SESSION_TTL_SECONDS;
    env.ADMIN_SESSION_TTL_SECONDS = 36000;
    try {
      const service = new AuthService(async () => credentials);
      const token = service.generateToken('account-id', 'test-session');
      const payload = service.verifyToken(token);
      assert.strictEqual(payload.sub, 'account-id');
      assert.strictEqual(payload.sid, 'test-session');
      assert.strictEqual(payload.role, undefined);
      assert.strictEqual(payload.exp! - payload.iat!, 36000);
    } finally {
      env.ADMIN_SESSION_TTL_SECONDS = originalTtl;
    }
  });

  test('JWT with wrong secret is rejected', () => {
    const originalSecret = env.JWT_SECRET;
    try {
      env.JWT_SECRET = 'secret1';
      const service = new AuthService(async () => credentials);
      const token = service.generateToken('account-id', 'test-session');
      env.JWT_SECRET = 'secret2';
      assert.throws(() => service.verifyToken(token));
    } finally {
      env.JWT_SECRET = originalSecret;
    }
  });
});
