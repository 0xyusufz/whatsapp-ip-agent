import { FastifyRequest, FastifyReply } from 'fastify';
import { env } from '../config/env';
import prisma from '../db/prisma';
import { authService } from '../services/authService';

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

    payload = authService.verifyToken(token);
  } catch (err) {
    return reply.status(401).send({ error: 'Unauthorized: Invalid or expired token' });
  }

  if (payload.sub !== 'admin' || typeof payload.sid !== 'string') {
    return reply.status(401).send({ error: 'Unauthorized: Invalid or expired token' });
  }

  const session = await prisma.adminSession.findUnique({
    where: { id: payload.sid },
    select: { expiresAt: true, revokedAt: true }
  });
  if (!session || session.revokedAt || session.expiresAt <= new Date()) {
    return reply.status(401).send({ error: 'Unauthorized: Invalid or expired session' });
  }
}
