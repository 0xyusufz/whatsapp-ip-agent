import type { PrismaClient } from '@prisma/client';
import prisma from '../db/prisma';
import {
  getApplicationDataRetentionCutoff,
  isAdminSessionRetentionCandidate,
  isConversationRetentionCandidate,
  isOutboundMessageRetentionCandidate,
  RETENTION_PAGE_SIZE
} from './applicationDataRetentionPolicy';

interface CleanupOptions {
  database?: PrismaClient;
  generatedAt?: Date;
}

interface CleanupModelResult {
  candidateCount: number;
  deletedCount: 0;
  notDeletedAfterRevalidation: 0;
}

export interface ApplicationDataRetentionCleanup {
  generatedAt: string;
  cutoff: string;
  mode: 'dry-run';
  models: {
    adminSessions: CleanupModelResult;
    conversations: {
      reportCandidateCount: number;
      deletedCount: 0;
      reason: string;
    };
    whatsappOutboundMessages: CleanupModelResult;
  };
}

interface CursorRow {
  id: string;
}

async function countPaged<T extends CursorRow>(
  readPage: (cursor?: string) => Promise<T[]>,
  isCandidate: (row: T) => boolean
): Promise<number> {
  let cursor: string | undefined;
  let total = 0;

  while (true) {
    const rows = await readPage(cursor);
    total += rows.filter(isCandidate).length;
    if (rows.length < RETENTION_PAGE_SIZE) return total;
    cursor = rows[rows.length - 1].id;
  }
}

function emptyResult(candidateCount: number): CleanupModelResult {
  return {
    candidateCount,
    deletedCount: 0,
    notDeletedAfterRevalidation: 0
  };
}

export async function cleanupApplicationDataRetention(
  options: CleanupOptions = {}
): Promise<ApplicationDataRetentionCleanup> {
  const database = options.database ?? prisma;
  const generatedAt = options.generatedAt ?? new Date();
  const cutoff = getApplicationDataRetentionCutoff(generatedAt);

  const adminSessionCandidates = await countPaged(
    cursor => database.adminSession.findMany({
      select: { id: true, createdAt: true, expiresAt: true, revokedAt: true },
      orderBy: { id: 'asc' },
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      take: RETENTION_PAGE_SIZE
    }),
    row => isAdminSessionRetentionCandidate(row, cutoff, generatedAt)
  );

  const conversationCandidates = await countPaged(
    cursor => database.conversation.findMany({
      select: {
        id: true,
        updatedAt: true,
        isCompleted: true,
        _count: { select: { leads: true } }
      },
      orderBy: { id: 'asc' },
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      take: RETENTION_PAGE_SIZE
    }),
    row => isConversationRetentionCandidate({
      ...row,
      leadCount: row._count.leads
    }, cutoff)
  );

  const outboundMessageCandidates = await countPaged(
    cursor => database.whatsappOutboundMessage.findMany({
      select: { id: true, updatedAt: true, status: true, lastError: true },
      orderBy: { id: 'asc' },
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      take: RETENTION_PAGE_SIZE
    }),
    row => isOutboundMessageRetentionCandidate(row, cutoff)
  );

  return {
    generatedAt: generatedAt.toISOString(),
    cutoff: cutoff.toISOString(),
    mode: 'dry-run',
    models: {
      adminSessions: emptyResult(adminSessionCandidates),
      conversations: {
        reportCandidateCount: conversationCandidates,
        deletedCount: 0,
        reason: 'Conversation deletion is disabled to avoid removing continuity state.'
      },
      whatsappOutboundMessages: emptyResult(outboundMessageCandidates)
    }
  };
}
