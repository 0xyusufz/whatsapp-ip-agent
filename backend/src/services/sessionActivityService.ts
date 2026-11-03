import { isIP } from 'node:net';
import Bowser from 'bowser';
import { Prisma, SessionActivityType, SessionEndReason } from '@prisma/client';
import prisma from '../db/prisma';

type Transaction = Prisma.TransactionClient;

export interface SessionClientDetails {
  clientIp: string | null;
  browser: string | null;
  browserVersion: string | null;
  operatingSystem: string | null;
  deviceType: 'desktop' | 'mobile' | 'tablet' | 'unknown';
}

export interface LoginActivityFilters {
  username?: string;
  dateFrom?: Date;
  dateToExclusive?: Date;
  status?: string;
  page: number;
  limit: number;
}

export interface AccountSessionActivityFilters {
  dateFrom?: Date;
  dateToExclusive?: Date;
  status?: string;
  page: number;
  limit: number;
}

const END_REASON_EVENT: Record<SessionEndReason, SessionActivityType> = {
  LOGOUT: SessionActivityType.LOGOUT,
  EXPIRED: SessionActivityType.EXPIRED,
  REPLACED: SessionActivityType.REPLACED,
  ACCOUNT_DISABLED: SessionActivityType.ACCOUNT_DISABLED,
  PASSWORD_RESET: SessionActivityType.PASSWORD_RESET
};

const STATUS_REASON: Record<string, SessionEndReason> = {
  logged_out: SessionEndReason.LOGOUT,
  expired: SessionEndReason.EXPIRED,
  replaced: SessionEndReason.REPLACED,
  disabled: SessionEndReason.ACCOUNT_DISABLED,
  password_reset: SessionEndReason.PASSWORD_RESET
};

const REASON_STATUS: Record<SessionEndReason, string> = {
  LOGOUT: 'logged_out',
  EXPIRED: 'expired',
  REPLACED: 'replaced',
  ACCOUNT_DISABLED: 'disabled',
  PASSWORD_RESET: 'password_reset'
};

export function parseSessionClientDetails(
  userAgent: string | undefined,
  requestIp: string | undefined
): SessionClientDetails {
  const ip = requestIp && isIP(requestIp) ? requestIp.slice(0, 45) : null;
  const agent = userAgent?.slice(0, 2048);
  if (!agent) {
    return {
      clientIp: ip,
      browser: null,
      browserVersion: null,
      operatingSystem: null,
      deviceType: 'unknown'
    };
  }

  const parser = Bowser.getParser(agent);
  const browser = parser.getBrowser();
  const operatingSystem = parser.getOS();
  const platformType = parser.getPlatform().type;
  const deviceType = platformType === 'mobile' || platformType === 'tablet' || platformType === 'desktop'
    ? platformType
    : 'unknown';

  return {
    clientIp: ip,
    browser: browser.name?.slice(0, 128) || null,
    browserVersion: browser.version?.slice(0, 64) || null,
    operatingSystem: [operatingSystem.name, operatingSystem.version].filter(Boolean).join(' ').slice(0, 128) || null,
    deviceType
  };
}

export async function endSession(
  transaction: Transaction,
  sessionId: string,
  requestedReason: SessionEndReason,
  now = new Date(),
  tokenExpiresAt?: Date
): Promise<boolean> {
  const session = await transaction.adminSession.findUnique({
    where: { id: sessionId },
    select: { id: true, accountId: true, expiresAt: true, revokedAt: true }
  });
  if (!session || session.revokedAt) return false;

  const expiryAt = tokenExpiresAt && tokenExpiresAt < session.expiresAt
    ? tokenExpiresAt
    : session.expiresAt;
  const expired = expiryAt <= now;
  const reason = expired ? SessionEndReason.EXPIRED : requestedReason;
  const occurredAt = expired ? expiryAt : now;
  const changed = await transaction.adminSession.updateMany({
    where: { id: sessionId, revokedAt: null },
    data: { revokedAt: now, endReason: reason }
  });
  if (changed.count !== 1) return false;

  await transaction.adminSessionActivity.create({
    data: {
      accountId: session.accountId,
      sessionId,
      event: END_REASON_EVENT[reason],
      occurredAt
    }
  });
  return true;
}

export async function endAccountSessions(
  transaction: Transaction,
  accountId: string,
  reason: SessionEndReason,
  now = new Date()
): Promise<void> {
  const sessions = await transaction.adminSession.findMany({
    where: { accountId, revokedAt: null },
    select: { id: true }
  });
  for (const session of sessions) {
    await endSession(transaction, session.id, reason, now);
  }
}

async function recordExpiredSessions(now: Date): Promise<void> {
  await prisma.$transaction(async (transaction) => {
    const sessions = await transaction.adminSession.findMany({
      where: { revokedAt: null, expiresAt: { lte: now } },
      select: { id: true }
    });
    for (const session of sessions) {
      await endSession(transaction, session.id, SessionEndReason.EXPIRED, now);
    }
  });
}

export async function listLoginActivity(filters: LoginActivityFilters) {
  const now = new Date();
  await recordExpiredSessions(now);
  const where: Prisma.AdminSessionWhereInput = {
    activities: { some: { event: SessionActivityType.LOGIN } },
    ...(filters.username ? { account: { username: { contains: filters.username, mode: 'insensitive' } } } : {}),
    ...(filters.dateFrom || filters.dateToExclusive
      ? {
          createdAt: {
            ...(filters.dateFrom ? { gte: filters.dateFrom } : {}),
            ...(filters.dateToExclusive ? { lt: filters.dateToExclusive } : {})
          }
        }
      : {})
  };
  const reason = filters.status ? STATUS_REASON[filters.status] : undefined;
  if (filters.status === 'active') {
    where.revokedAt = null;
    where.expiresAt = { gt: now };
  } else if (filters.status === 'revoked_unknown') {
    where.revokedAt = { not: null };
    where.endReason = null;
  } else if (reason) {
    where.endReason = reason;
  }

  const [total, sessions] = await prisma.$transaction([
    prisma.adminSession.count({ where }),
    prisma.adminSession.findMany({
      where,
      include: {
        account: { select: { username: true } },
        activities: {
          select: { id: true, event: true, occurredAt: true },
          orderBy: { occurredAt: 'asc' }
        }
      },
      orderBy: { createdAt: 'desc' },
      skip: (filters.page - 1) * filters.limit,
      take: filters.limit
    })
  ]);

  return {
    items: sessions.map((session) => {
      const endingEvent = session.activities.find((activity) => activity.event !== SessionActivityType.LOGIN);
      const loginEvent = session.activities.find((activity) => activity.event === SessionActivityType.LOGIN);
      if (!loginEvent) throw new Error('Login activity record is missing for a listed session');
      const endAt = endingEvent?.occurredAt ?? session.revokedAt;
      const status = session.endReason
        ? REASON_STATUS[session.endReason]
        : session.revokedAt
          ? 'revoked_unknown'
          : 'active';
      return {
        id: loginEvent.id,
        username: session.account.username,
        loginAt: session.createdAt,
        lastActivityAt: null,
        endAt,
        durationMs: Math.max(0, (endAt ?? now).getTime() - session.createdAt.getTime()),
        status,
        browser: session.browser,
        browserVersion: session.browserVersion,
        operatingSystem: session.operatingSystem,
        deviceType: session.deviceType ?? 'unknown',
        clientIp: session.clientIp
      };
    }),
    page: filters.page,
    limit: filters.limit,
    total
  };
}

export async function listAccountSessionActivity(accountId: string, filters: AccountSessionActivityFilters) {
  const account = await prisma.adminAccount.findUnique({
    where: { id: accountId },
    select: { id: true, username: true, role: true, enabled: true }
  });
  if (!account) return null;

  const now = new Date();
  const where: Prisma.AdminSessionWhereInput = {
    accountId,
    ...(filters.dateFrom || filters.dateToExclusive
      ? {
          createdAt: {
            ...(filters.dateFrom ? { gte: filters.dateFrom } : {}),
            ...(filters.dateToExclusive ? { lt: filters.dateToExclusive } : {})
          }
        }
      : {})
  };
  const reason = filters.status ? STATUS_REASON[filters.status] : undefined;
  if (filters.status === 'active') {
    where.revokedAt = null;
    where.expiresAt = { gt: now };
  } else if (filters.status === 'expired') {
    where.OR = [
      { endReason: SessionEndReason.EXPIRED },
      { revokedAt: null, expiresAt: { lte: now } }
    ];
  } else if (filters.status === 'revoked_unknown') {
    where.revokedAt = { not: null };
    where.endReason = null;
  } else if (reason) {
    where.endReason = reason;
  }

  const [total, sessions] = await prisma.$transaction([
    prisma.adminSession.count({ where }),
    prisma.adminSession.findMany({
      where,
      include: {
        activities: {
          where: { accountId },
          select: { id: true, event: true, occurredAt: true },
          orderBy: { occurredAt: 'asc' }
        }
      },
      orderBy: { createdAt: 'desc' },
      skip: (filters.page - 1) * filters.limit,
      take: filters.limit
    })
  ]);

  return {
    account,
    page: filters.page,
    limit: filters.limit,
    total,
    items: sessions.map((session) => {
      const endingEvent = session.activities.find((activity) => activity.event !== SessionActivityType.LOGIN);
      const status = session.endReason
        ? REASON_STATUS[session.endReason]
        : session.revokedAt
          ? 'revoked_unknown'
          : session.expiresAt <= now
            ? 'expired'
            : 'active';
      return {
        id: session.id,
        status,
        loginAt: session.createdAt,
        endAt: endingEvent?.occurredAt ?? session.revokedAt ??
          (status === 'expired' ? session.expiresAt : null),
        endAtType: endingEvent || session.revokedAt
          ? 'recorded'
          : status === 'expired'
            ? 'expiry_deadline'
            : null,
        endReason: session.endReason,
        browser: session.browser,
        browserVersion: session.browserVersion,
        operatingSystem: session.operatingSystem,
        deviceType: session.deviceType ?? 'unknown',
        clientIp: session.clientIp,
        events: session.activities.map((activity) => ({
          id: activity.id,
          event: activity.event,
          occurredAt: activity.occurredAt
        }))
      };
    })
  };
}
