import type { PrismaClient } from '@prisma/client';
import prisma from '../db/prisma';

const PAGE_SIZE = 2_000;
const AMBIGUOUS_DELIVERY_MARKER = 'delivery outcome unknown';

export interface RetentionModelCount {
  total: number;
  eligibleCandidatesForReview: number;
  excluded: number;
}

export interface ApplicationDataRetentionReport {
  generatedAt: string;
  cutoff: string;
  models: {
    adminSessions: RetentionModelCount;
    conversations: RetentionModelCount;
    leads: RetentionModelCount;
    followUps: RetentionModelCount;
    internalNotes: RetentionModelCount;
    activities: RetentionModelCount;
    processedWhatsappMessages: RetentionModelCount;
    whatsappOutboundMessages: RetentionModelCount;
  };
}

interface CursorRow {
  cursor: string;
}

async function countPaged<T extends CursorRow>(
  readPage: (cursor?: string) => Promise<T[]>,
  isCandidate: (row: T) => boolean
): Promise<RetentionModelCount> {
  let cursor: string | undefined;
  let total = 0;
  let eligibleCandidatesForReview = 0;

  while (true) {
    const rows = await readPage(cursor);
    total += rows.length;
    eligibleCandidatesForReview += rows.filter(isCandidate).length;
    if (rows.length < PAGE_SIZE) break;
    cursor = rows[rows.length - 1].cursor;
  }

  return {
    total,
    eligibleCandidatesForReview,
    excluded: total - eligibleCandidatesForReview
  };
}

function isAmbiguousDeliveryError(lastError: string | null): boolean {
  return lastError?.toLowerCase().includes(AMBIGUOUS_DELIVERY_MARKER) ?? false;
}

export async function createApplicationDataRetentionReport(
  database: PrismaClient = prisma,
  generatedAt: Date = new Date()
): Promise<ApplicationDataRetentionReport> {
  const cutoffDate = new Date(Date.UTC(
    generatedAt.getUTCFullYear(),
    generatedAt.getUTCMonth() - 2,
    1
  ));
  const cutoff = cutoffDate.toISOString();
  const now = generatedAt;

  const adminSessions = await countPaged(
    async cursor => (await database.adminSession.findMany({
      select: { id: true, createdAt: true, expiresAt: true, revokedAt: true },
      orderBy: { id: 'asc' },
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      take: PAGE_SIZE
    })).map(row => ({ ...row, cursor: row.id })),
    row => row.createdAt < cutoffDate && (row.revokedAt !== null || row.expiresAt <= now)
  );

  const conversations = await countPaged(
    async cursor => (await database.conversation.findMany({
      select: {
        id: true,
        updatedAt: true,
        isCompleted: true,
        _count: { select: { leads: true } }
      },
      orderBy: { id: 'asc' },
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      take: PAGE_SIZE
    })).map(row => ({ ...row, cursor: row.id })),
    row => row.isCompleted && row.updatedAt < cutoffDate && row._count.leads === 0
  );

  const leads = await countPaged(
    async cursor => (await database.lead.findMany({
      select: { id: true },
      orderBy: { id: 'asc' },
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      take: PAGE_SIZE
    })).map(row => ({ cursor: row.id })),
    () => false
  );

  const followUps = await countPaged(
    async cursor => (await database.followUp.findMany({
      select: { id: true },
      orderBy: { id: 'asc' },
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      take: PAGE_SIZE
    })).map(row => ({ cursor: row.id })),
    () => false
  );

  const internalNotes = await countPaged(
    async cursor => (await database.internalNote.findMany({
      select: { id: true },
      orderBy: { id: 'asc' },
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      take: PAGE_SIZE
    })).map(row => ({ cursor: row.id })),
    () => false
  );

  const activities = await countPaged(
    async cursor => (await database.activity.findMany({
      select: { id: true },
      orderBy: { id: 'asc' },
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      take: PAGE_SIZE
    })).map(row => ({ cursor: row.id })),
    () => false
  );

  const processedWhatsappMessages = await countPaged(
    async cursor => (await database.processedWhatsappMessage.findMany({
      select: { messageId: true },
      orderBy: { messageId: 'asc' },
      ...(cursor ? { cursor: { messageId: cursor }, skip: 1 } : {}),
      take: PAGE_SIZE
    })).map(row => ({ cursor: row.messageId })),
    () => false
  );

  const whatsappOutboundMessages = await countPaged(
    async cursor => (await database.whatsappOutboundMessage.findMany({
      select: { id: true, updatedAt: true, status: true, lastError: true },
      orderBy: { id: 'asc' },
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      take: PAGE_SIZE
    })).map(row => ({ ...row, cursor: row.id })),
    row => ['sent', 'failed'].includes(row.status) &&
      row.updatedAt < cutoffDate &&
      !isAmbiguousDeliveryError(row.lastError)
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
