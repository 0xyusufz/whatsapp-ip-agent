import bcrypt from 'bcryptjs';
import jwt, { type JwtPayload } from 'jsonwebtoken';
import { env } from '../config/env';
import prisma from '../db/prisma';

export class AuthService {
  async validateLogin(username: string, password: string): Promise<boolean> {
    if (username !== env.ADMIN_USERNAME) {
      return false;
    }
    return bcrypt.compare(password, env.ADMIN_PASSWORD_HASH);
  }

  generateToken(sessionId: string): string {
    return jwt.sign({ sub: 'admin', sid: sessionId }, env.JWT_SECRET, {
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

  async createSession(): Promise<string> {
    const expiresAt = new Date(Date.now() + env.ADMIN_SESSION_TTL_SECONDS * 1000);
    const session = await prisma.adminSession.create({ data: { expiresAt } });
    return this.generateToken(session.id);
  }

  async revokeToken(token: string | undefined): Promise<void> {
    if (!token) return;

    let payload: JwtPayload;
    try {
      payload = this.verifyToken(token, true);
    } catch {
      return;
    }

    if (typeof payload.sid !== 'string') return;
    await prisma.adminSession.updateMany({
      where: { id: payload.sid, revokedAt: null },
      data: { revokedAt: new Date() }
    });
  }
}

export const authService = new AuthService();
