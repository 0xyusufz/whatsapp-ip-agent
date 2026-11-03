import bcrypt from 'bcryptjs';
import jwt, { type JwtPayload } from 'jsonwebtoken';
import { AccountRole, Prisma, SessionActivityType, SessionEndReason } from '@prisma/client';
import { env } from '../config/env';
import prisma from '../db/prisma';
import { normalizeUsername } from './accountService';
import { endSession, parseSessionClientDetails, SessionClientDetails } from './sessionActivityService';

export interface AuthenticatedAccount {
  id: string;
  username: string;
  role: AccountRole;
}

export interface LoginAccount {
  id: string;
  username: string;
  passwordHash: string;
  role: AccountRole;
  enabled: boolean;
}

export interface LoginResult {
  account: AuthenticatedAccount;
  passwordHash: string;
}

export type AccountLookup = (username: string) => Promise<LoginAccount | null>;

const databaseAccountLookup: AccountLookup = async (username) =>
  prisma.adminAccount.findFirst({ where: { username } });

export class AuthService {
  constructor(private readonly accountLookup: AccountLookup = databaseAccountLookup) {}

  async validateLogin(username: string, password: string): Promise<LoginResult | null> {
    let normalizedUsername: string;
    try {
      normalizedUsername = normalizeUsername(username);
    } catch {
      return null;
    }

    const account = await this.accountLookup(normalizedUsername);
    if (!account) return null;
    const passwordMatches = await bcrypt.compare(password, account.passwordHash);
    if (!passwordMatches || !account.enabled) return null;
    return {
      account: { id: account.id, username: account.username, role: account.role },
      passwordHash: account.passwordHash
    };
  }

  generateToken(accountId: string, sessionId: string): string {
    return jwt.sign({ sub: accountId, sid: sessionId }, env.JWT_SECRET, {
      expiresIn: env.ADMIN_SESSION_TTL_SECONDS
    });
  }

  verifyToken(token: string, ignoreExpiration = false): JwtPayload {
    const payload = jwt.verify(token, env.JWT_SECRET, { ignoreExpiration });
    if (typeof payload === 'string') {
      throw new Error('Invalid authentication token payload');
    }
    return payload;
  }

  async createSession(
    accountId: string,
    expectedPasswordHash: string,
    clientDetails: SessionClientDetails = parseSessionClientDetails(undefined, undefined)
  ): Promise<string | null> {
    const now = new Date();
    const expiresAt = new Date(now.getTime() + env.ADMIN_SESSION_TTL_SECONDS * 1000);
    const session = await prisma.$transaction(async (transaction) => {
      await transaction.$queryRaw`SELECT "id" FROM "admin_accounts" WHERE "id" = ${accountId} FOR UPDATE`;
      const account = await transaction.adminAccount.findUnique({
        where: { id: accountId },
        select: { enabled: true, passwordHash: true }
      });
      if (!account?.enabled || account.passwordHash !== expectedPasswordHash) return null;
      const previousSessions = await transaction.adminSession.findMany({
        where: { accountId, revokedAt: null },
        select: { id: true }
      });
      for (const previous of previousSessions) {
        await endSession(transaction, previous.id, SessionEndReason.REPLACED, now);
      }
      const created = await transaction.adminSession.create({
        data: { accountId, expiresAt, ...clientDetails }
      });
      await transaction.adminSessionActivity.create({
        data: {
          accountId,
          sessionId: created.id,
          event: SessionActivityType.LOGIN,
          occurredAt: now
        }
      });
      return created;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
    if (!session) return null;
    return this.generateToken(accountId, session.id);
  }

  async revokeToken(token: string | undefined): Promise<void> {
    if (!token) return;

    let payload: JwtPayload;
    try {
      payload = this.verifyToken(token, true);
    } catch {
      return;
    }

    const sessionId = payload.sid;
    if (typeof sessionId !== 'string') return;
    const tokenExpiresAt = typeof payload.exp === 'number' ? new Date(payload.exp * 1000) : undefined;
    const now = new Date();
    await prisma.$transaction(async (transaction) => {
      await endSession(transaction, sessionId, SessionEndReason.LOGOUT, now, tokenExpiresAt);
    });
  }
}

export const authService = new AuthService();
