import type { PrismaClient } from '@prisma/client';
import prisma from '../db/prisma';
import {
  getApplicationDataRetentionCutoff,
  buildConversationDependencyInventory,
  isAdminSessionRetentionCandidate,
  isConversationRetentionCandidate,
  isOutboundMessageRetentionCandidate,
  RETENTION_PAGE_SIZE
} from './applicationDataRetentionPolicy';
import {
  createLeadRetentionGroupReport
} from './applicationDataRetentionReport';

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
  leadGroups: {
    totalGroups: number;
    eligibleGroupsForReview: number;
    retainedGroups: number;
    groups: Array<{
      conversationId: string;
      leadIds: string[];
      leadCount: number;
      eligibleForReview: boolean;
      skipReasons: string[];
      dependentCounts: {
        followUps: number;
        internalNotes: number;
        activities: number;
      };
    }>;
  };
  models: {
    adminSessions: CleanupModelResult;
    conversations: {
      reportCandidateCount: number;
      dependencyInventoryIncompleteCount: number;
      retentionOutcomeDependencyWarning: {
        referenceCount: number;
        deletionApproved: false;
        message: 'Dependency references require review; this warning is not approval for deletion.';
      };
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
  isCandidate: (row: T) => boolean,
  onCandidate?: (row: T) => void,
  onRow?: (row: T) => void
): Promise<number> {
  let cursor: string | undefined;
  let total = 0;

  while (true) {
    const rows = await readPage(cursor);
    for (const row of rows) {
      onRow?.(row);
      if (!isCandidate(row)) continue;
      total += 1;
      onCandidate?.(row);
    }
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

  let retentionOutcomeDependencyWarningReferenceCount = 0;
  let dependencyInventoryIncompleteCount = 0;
  const conversationCandidates = await countPaged(
    async cursor => (await database.conversation.findMany({
      select: {
        id: true,
        updatedAt: true,
        isCompleted: true,
        leads: {
          select: {
            _count: { select: { followUps: true, notes: true, activities: true } }
          }
        },
        _count: { select: { leads: true, retentionOutcomes: true } }
      },
      orderBy: { id: 'asc' },
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      take: RETENTION_PAGE_SIZE
    })).map(row => ({
      ...row,
      dependencyInventory: buildConversationDependencyInventory(row)
    })),
    row => isConversationRetentionCandidate(row, cutoff),
    undefined,
    row => {
      if (row.dependencyInventory.status !== 'complete') {
        dependencyInventoryIncompleteCount += 1;
      }
      if (row.dependencyInventory.status === 'complete' &&
        row.updatedAt < cutoff &&
        row.dependencyInventory.linkedLeadCount === 0) {
        retentionOutcomeDependencyWarningReferenceCount +=
          row.dependencyInventory.retentionOutcomeReferenceCount ?? 0;
      }
    }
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
  const leadGroups = await createLeadRetentionGroupReport(database, cutoff);

  return {
    generatedAt: generatedAt.toISOString(),
    cutoff: cutoff.toISOString(),
    mode: 'dry-run',
    leadGroups,
    models: {
      adminSessions: emptyResult(adminSessionCandidates),
      conversations: {
        reportCandidateCount: conversationCandidates,
        dependencyInventoryIncompleteCount,
        retentionOutcomeDependencyWarning: {
          referenceCount: retentionOutcomeDependencyWarningReferenceCount,
          deletionApproved: false,
          message: 'Dependency references require review; this warning is not approval for deletion.'
        },
        deletedCount: 0,
        reason: 'Conversation deletion is disabled to avoid removing continuity state.'
      },
      whatsappOutboundMessages: emptyResult(outboundMessageCandidates)
    }
  };
}
