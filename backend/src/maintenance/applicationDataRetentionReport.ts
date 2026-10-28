import type { PrismaClient } from '@prisma/client';
import prisma from '../db/prisma';
import {
  getApplicationDataRetentionCutoff,
  evaluateLeadRetentionGroup,
  buildConversationDependencyInventory,
  isAdminSessionRetentionCandidate,
  isConversationRetentionCandidate,
  isOutboundMessageRetentionCandidate,
  RETENTION_PAGE_SIZE
} from './applicationDataRetentionPolicy';

export interface RetentionModelCount {
  total: number;
  eligibleCandidatesForReview: number;
  excluded: number;
}

export interface RetentionConversationCount extends RetentionModelCount {
  dependencyInventoryIncompleteCount: number;
  retentionOutcomeDependencyWarning: {
    referenceCount: number;
    deletionApproved: false;
    message: 'Dependency references require review; this warning is not approval for deletion.';
  };
}

export interface ApplicationDataRetentionReport {
  generatedAt: string;
  cutoff: string;
  models: {
    adminSessions: RetentionModelCount;
    conversations: RetentionConversationCount;
    leads: RetentionModelCount;
    followUps: RetentionModelCount;
    internalNotes: RetentionModelCount;
    activities: RetentionModelCount;
    processedWhatsappMessages: RetentionModelCount;
    whatsappOutboundMessages: RetentionModelCount;
  };
}

export interface LeadRetentionGroupReport {
  totalGroups: number;
  eligibleGroupsForReview: number;
  retainedGroups: number;
  groups: ReturnType<typeof evaluateLeadRetentionGroup>[];
}

interface CursorRow {
  cursor: string;
}

async function countPaged<T extends CursorRow>(
  readPage: (cursor?: string) => Promise<T[]>,
  isCandidate: (row: T) => boolean,
  onCandidate?: (row: T) => void,
  onRow?: (row: T) => void
): Promise<RetentionModelCount> {
  let cursor: string | undefined;
  let total = 0;
  let eligibleCandidatesForReview = 0;

  while (true) {
    const rows = await readPage(cursor);
    total += rows.length;
    for (const row of rows) {
      onRow?.(row);
      if (!isCandidate(row)) continue;
      eligibleCandidatesForReview += 1;
      onCandidate?.(row);
    }
    if (rows.length < RETENTION_PAGE_SIZE) break;
    cursor = rows[rows.length - 1].cursor;
  }

  return {
    total,
    eligibleCandidatesForReview,
    excluded: total - eligibleCandidatesForReview
  };
}

export async function createLeadRetentionGroupReport(
  database: PrismaClient,
  cutoff: Date
): Promise<LeadRetentionGroupReport> {
  let cursor: string | undefined;
  const groups: LeadRetentionGroupReport['groups'] = [];

  while (true) {
    const conversations = await database.conversation.findMany({
      where: { leads: { some: {} } },
      select: {
        id: true,
        leads: {
          orderBy: { id: 'asc' },
          select: {
            id: true,
            status: true,
            closedAt: true,
            followUps: { select: { status: true } },
            _count: {
              select: {
                followUps: true,
                notes: true,
                activities: true
              }
            }
          }
        }
      },
      orderBy: { id: 'asc' },
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      take: RETENTION_PAGE_SIZE
    });

    groups.push(...conversations.map(conversation => evaluateLeadRetentionGroup(
      conversation.id,
      conversation.leads.map(lead => ({
        id: lead.id,
        status: lead.status,
        closedAt: lead.closedAt,
        followUps: lead.followUps,
        dependentCounts: {
          followUps: lead._count.followUps,
          internalNotes: lead._count.notes,
          activities: lead._count.activities
        }
      })),
      cutoff
    )));

    if (conversations.length < RETENTION_PAGE_SIZE) break;
    cursor = conversations[conversations.length - 1].id;
  }

  const eligibleGroupsForReview = groups.filter(group => group.eligibleForReview).length;
  return {
    totalGroups: groups.length,
    eligibleGroupsForReview,
    retainedGroups: groups.length - eligibleGroupsForReview,
    groups
  };
}

export async function createApplicationDataRetentionReport(
  database: PrismaClient = prisma,
  generatedAt: Date = new Date()
): Promise<ApplicationDataRetentionReport> {
  const cutoffDate = getApplicationDataRetentionCutoff(generatedAt);
  const cutoff = cutoffDate.toISOString();
  const now = generatedAt;

  const adminSessions = await countPaged(
    async cursor => (await database.adminSession.findMany({
      select: { id: true, createdAt: true, expiresAt: true, revokedAt: true },
      orderBy: { id: 'asc' },
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      take: RETENTION_PAGE_SIZE
    })).map(row => ({ ...row, cursor: row.id })),
    row => isAdminSessionRetentionCandidate(row, cutoffDate, now)
  );

  let retentionOutcomeDependencyWarningReferenceCount = 0;
  let dependencyInventoryIncompleteCount = 0;
  const conversationCounts = await countPaged(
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
      cursor: row.id,
      dependencyInventory: buildConversationDependencyInventory(row)
    })),
    row => isConversationRetentionCandidate(row, cutoffDate),
    undefined,
    row => {
      if (row.dependencyInventory.status !== 'complete') {
        dependencyInventoryIncompleteCount += 1;
      }
      if (row.dependencyInventory.status === 'complete' &&
        row.updatedAt < cutoffDate &&
        row.dependencyInventory.linkedLeadCount === 0) {
        retentionOutcomeDependencyWarningReferenceCount +=
          row.dependencyInventory.retentionOutcomeReferenceCount ?? 0;
      }
    }
  );
  const conversations: RetentionConversationCount = {
    ...conversationCounts,
    dependencyInventoryIncompleteCount,
    retentionOutcomeDependencyWarning: {
      referenceCount: retentionOutcomeDependencyWarningReferenceCount,
      deletionApproved: false,
      message: 'Dependency references require review; this warning is not approval for deletion.'
    }
  };

  const leads = await countPaged(
    async cursor => (await database.lead.findMany({
      select: { id: true },
      orderBy: { id: 'asc' },
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      take: RETENTION_PAGE_SIZE
    })).map(row => ({ cursor: row.id })),
    () => false
  );

  const followUps = await countPaged(
    async cursor => (await database.followUp.findMany({
      select: { id: true },
      orderBy: { id: 'asc' },
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      take: RETENTION_PAGE_SIZE
    })).map(row => ({ cursor: row.id })),
    () => false
  );

  const internalNotes = await countPaged(
    async cursor => (await database.internalNote.findMany({
      select: { id: true },
      orderBy: { id: 'asc' },
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      take: RETENTION_PAGE_SIZE
    })).map(row => ({ cursor: row.id })),
    () => false
  );

  const activities = await countPaged(
    async cursor => (await database.activity.findMany({
      select: { id: true },
      orderBy: { id: 'asc' },
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      take: RETENTION_PAGE_SIZE
    })).map(row => ({ cursor: row.id })),
    () => false
  );

  const processedWhatsappMessages = await countPaged(
    async cursor => (await database.processedWhatsappMessage.findMany({
      select: { messageId: true },
      orderBy: { messageId: 'asc' },
      ...(cursor ? { cursor: { messageId: cursor }, skip: 1 } : {}),
      take: RETENTION_PAGE_SIZE
    })).map(row => ({ cursor: row.messageId })),
    () => false
  );

  const whatsappOutboundMessages = await countPaged(
    async cursor => (await database.whatsappOutboundMessage.findMany({
      select: { id: true, updatedAt: true, status: true, lastError: true },
      orderBy: { id: 'asc' },
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      take: RETENTION_PAGE_SIZE
    })).map(row => ({ ...row, cursor: row.id })),
    row => isOutboundMessageRetentionCandidate(row, cutoffDate)
  );

  return {
    generatedAt: generatedAt.toISOString(),
    cutoff,
    models: {
      adminSessions,
      conversations,
      leads,
      followUps,
      internalNotes,
      activities,
      processedWhatsappMessages,
      whatsappOutboundMessages
    }
  };
}
