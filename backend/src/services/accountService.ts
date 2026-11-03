import bcrypt from 'bcryptjs';
import { AccountRole, Prisma, SessionEndReason } from '@prisma/client';
import prisma from '../db/prisma';
import { endAccountSessions } from './sessionActivityService';

const MAX_USERNAME_LENGTH = 128;
const MIN_PASSWORD_LENGTH = 12;
const MAX_PASSWORD_BYTES = 72;
const BCRYPT_ROUNDS = 12;

export class AccountOperationError extends Error {
  constructor(
    message: string,
    readonly statusCode: 400 | 403 | 404 | 409
  ) {
    super(message);
    this.name = 'AccountOperationError';
  }
}

export function normalizeUsername(username: string): string {
  const normalized = username.trim().toLowerCase();
  if (
    normalized.length === 0 ||
    Array.from(normalized).length > MAX_USERNAME_LENGTH ||
    /[\u0000-\u001f\u007f-\u009f]/u.test(normalized)
  ) {
    throw new AccountOperationError(
      `Username must be 1-${MAX_USERNAME_LENGTH} characters without control characters`,
      400
    );
  }
  return normalized;
}

export function validateAccountPassword(password: string): void {
  if (
    password.length < MIN_PASSWORD_LENGTH ||
    Buffer.byteLength(password, 'utf8') > MAX_PASSWORD_BYTES
  ) {
    throw new AccountOperationError(
      `Password must be at least ${MIN_PASSWORD_LENGTH} characters and at most ${MAX_PASSWORD_BYTES} UTF-8 bytes`,
      400
    );
  }
}

function isUniqueConstraintError(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

const publicAccountSelect = {
  id: true,
  username: true,
  role: true,
  enabled: true,
  createdAt: true,
  updatedAt: true
} as const;

export class AccountService {
  async listAccounts() {
    return prisma.adminAccount.findMany({
      select: publicAccountSelect,
      orderBy: [{ role: 'asc' }, { username: 'asc' }]
    });
  }

  async createClient(username: string, password: string) {
    const normalizedUsername = normalizeUsername(username);
    validateAccountPassword(password);
    const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);

    try {
      return await prisma.adminAccount.create({
        data: {
          username: normalizedUsername,
          passwordHash,
          role: AccountRole.CLIENT
        },
        select: publicAccountSelect
      });
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        throw new AccountOperationError('An account with that username already exists', 409);
      }
      throw error;
    }
  }

  async setEnabled(accountId: string, enabled: boolean, clientsOnly = false) {
    return prisma.$transaction(async (transaction) => {
      const account = await transaction.adminAccount.findUnique({
        where: { id: accountId }
      });
      if (!account) throw new AccountOperationError('Account not found', 404);
      if (clientsOnly && account.role !== AccountRole.CLIENT) {
        throw new AccountOperationError('Only client accounts can be managed here', 403);
      }

      if (!enabled && account.role === AccountRole.ADMIN) {
        const otherActiveAdmins = await transaction.adminAccount.count({
          where: { role: AccountRole.ADMIN, enabled: true, id: { not: accountId } }
        });
        if (otherActiveAdmins === 0) {
          throw new AccountOperationError('The last active administrator cannot be disabled', 409);
        }
      }

      const updated = await transaction.adminAccount.update({
        where: { id: accountId },
        data: { enabled },
        select: publicAccountSelect
      });

      if (!enabled) {
        await endAccountSessions(transaction, accountId, SessionEndReason.ACCOUNT_DISABLED);
      }

      return updated;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  }

  async setClientEnabled(accountId: string, enabled: boolean) {
    return this.setEnabled(accountId, enabled, true);
  }

  async disable(accountId: string) {
    return this.setEnabled(accountId, false);
  }

  async disableClient(accountId: string) {
    return this.setEnabled(accountId, false, true);
  }

  async resetPassword(accountId: string, password: string) {
    validateAccountPassword(password);
    const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);

    return prisma.$transaction(async (transaction) => {
      const account = await transaction.adminAccount.findUnique({
        where: { id: accountId }
      });
      if (!account) throw new AccountOperationError('Account not found', 404);
      if (account.role !== AccountRole.CLIENT) {
        throw new AccountOperationError('Only client passwords can be reset here', 409);
      }

      const updated = await transaction.adminAccount.update({
        where: { id: accountId },
        data: { passwordHash },
        select: publicAccountSelect
      });
      await endAccountSessions(transaction, accountId, SessionEndReason.PASSWORD_RESET);
      return updated;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  }
}

export const accountService = new AccountService();
