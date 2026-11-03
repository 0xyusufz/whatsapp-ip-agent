import { FastifyRequest, FastifyReply } from 'fastify';
import { SessionEndReason } from '@prisma/client';
import { env } from '../config/env';
import prisma from '../db/prisma';
import { authService } from '../services/authService';
import { endSession } from '../services/sessionActivityService';

declare module 'fastify' {
  interface FastifyRequest {
    authAccount: { id: string; username: string; role: 'ADMIN' | 'CLIENT' } | null;
  }
}

export function isAllowedRequestOrigin(origin: string | undefined, allowedOrigin: string): boolean {
  if (!origin) return false;
  try {
    return origin === new URL(allowedOrigin).origin;
  } catch {
    throw new Error('CORS_ORIGIN must be a valid absolute origin');
  }
}

export async function verifyRequestOrigin(request: FastifyRequest, reply: FastifyReply) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(request.method)) return;

  const origin = request.headers.origin;
  if (!isAllowedRequestOrigin(origin, env.CORS_ORIGIN)) {
    if (!origin) return reply.status(403).send({ error: 'Origin header is required' });
    return reply.status(403).send({ error: 'Invalid request origin' });
  }
}

export async function verifyAuthCookie(request: FastifyRequest, reply: FastifyReply) {
  let payload;
  try {
    const token = request.cookies.auth_token;
    if (!token) {
      return reply.status(401).send({ error: 'Unauthorized: No token provided' });
    }

    payload = authService.verifyToken(token, true);
  } catch (err) {
    return reply.status(401).send({ error: 'Unauthorized: Invalid or expired token' });
  }

  if (
    typeof payload.sub !== 'string' ||
    typeof payload.sid !== 'string' ||
    typeof payload.exp !== 'number'
  ) {
    return reply.status(401).send({ error: 'Unauthorized: Invalid or expired token' });
  }

  const session = await prisma.adminSession.findUnique({
    where: { id: payload.sid },
    include: { account: { select: { id: true, username: true, role: true, enabled: true } } }
  });
  if (!session || session.revokedAt || session.accountId !== payload.sub) {
    return reply.status(401).send({ error: 'Unauthorized: Invalid or expired session' });
  }

  const now = new Date();
  if (payload.exp * 1000 <= now.getTime() || session.expiresAt <= now) {
    const tokenExpiresAt = new Date(payload.exp * 1000);
    try {
      await prisma.$transaction((transaction) =>
        endSession(transaction, session.id, SessionEndReason.EXPIRED, now, tokenExpiresAt)
      );
    } catch (error) {
      request.log.error({ err: error, sessionId: session.id }, 'Unable to record expired session activity');
      return reply.status(503).send({ error: 'Session verification is temporarily unavailable' });
    }
    return reply.status(401).send({ error: 'Unauthorized: Session expired' });
  }

  if (!session.account.enabled) {
    try {
      await prisma.$transaction((transaction) =>
        endSession(transaction, session.id, SessionEndReason.ACCOUNT_DISABLED, now)
      );
    } catch (error) {
      request.log.error({ err: error, sessionId: session.id }, 'Unable to record disabled-account session activity');
      return reply.status(503).send({ error: 'Session verification is temporarily unavailable' });
    }
    return reply.status(401).send({ error: 'Unauthorized: Account is disabled' });
  }

  request.authAccount = {
    id: session.account.id,
    username: session.account.username,
    role: session.account.role
  };
}

export async function requireAdministrator(request: FastifyRequest, reply: FastifyReply) {
  if (request.authAccount?.role !== 'ADMIN') {
    return reply.status(403).send({ error: 'Administrator access required' });
  }
}
