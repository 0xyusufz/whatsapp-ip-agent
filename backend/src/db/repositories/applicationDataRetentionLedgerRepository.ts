import type { Prisma, PrismaClient } from '@prisma/client';

type RetentionDatabaseClient = PrismaClient | Prisma.TransactionClient;

export interface MonthlyRetentionRunClaim {
  monthKey: string;
  scheduledAt: Date;
  generatedAt: Date;
  cutoff: Date;
  report?: Prisma.InputJsonValue;
}

export interface RetentionGroupOutcomeInput {
  runId: string;
  conversationId: string;
  status: string;
  reason?: string | null;
  leadCount: number;
  followUpCount: number;
  internalNoteCount: number;
  activityCount: number;
}

export class RetentionOutcomeConflictError extends Error {
  constructor() {
    super('A retention outcome already exists with conflicting semantic fields.');
    this.name = 'RetentionOutcomeConflictError';
  }
}

export class RetentionOutcomeReconciliationError extends Error {
  constructor() {
    super('A skipped retention outcome insert could not be reconciled with an existing record.');
    this.name = 'RetentionOutcomeReconciliationError';
  }
}

function isUniqueConstraintErrorFor(error: unknown, targets: readonly string[]): boolean {
  if (typeof error !== 'object' || error === null || !('code' in error) ||
    (error as { code?: unknown }).code !== 'P2002' || !('meta' in error)) {
    return false;
  }
  const target = (error as { meta?: { target?: unknown } }).meta?.target;
  const values = Array.isArray(target) ? target : typeof target === 'string' ? [target] : [];
  return values.some(value =>
    typeof value === 'string' && targets.some(expected => value.includes(expected))
  );
}

export async function claimMonthlyRetentionRun(
  database: RetentionDatabaseClient,
  claim: MonthlyRetentionRunClaim
): Promise<{ claimed: boolean; runId: string | null }> {
  try {
    const run = await database.applicationDataRetentionRun.create({
      data: {
        monthKey: claim.monthKey,
        scheduledAt: claim.scheduledAt,
        generatedAt: claim.generatedAt,
        cutoff: claim.cutoff,
        ...(claim.report === undefined ? {} : { report: claim.report })
      },
      select: { id: true }
    });
    return { claimed: true, runId: run.id };
  } catch (error) {
    if (isUniqueConstraintErrorFor(error, [
      'monthKey',
      'month_key',
      'application_data_retention_runs_month_key_key'
    ])) {
      return { claimed: false, runId: null };
    }
    throw error;
  }
}

/**
 * Returns true when inserted and false only for an identical persisted duplicate.
 * Contradictory or unreconcilable duplicates throw instead of replacing stored data.
 */
export async function recordRetentionGroupOutcome(
  database: RetentionDatabaseClient,
  outcome: RetentionGroupOutcomeInput
): Promise<boolean> {
  const reason = outcome.reason ?? null;
  const inserted = await database.applicationDataRetentionGroupOutcome.createMany({
    data: {
      runId: outcome.runId,
      conversationId: outcome.conversationId,
      status: outcome.status,
      reason,
      leadCount: outcome.leadCount,
      followUpCount: outcome.followUpCount,
      internalNoteCount: outcome.internalNoteCount,
      activityCount: outcome.activityCount
    },
    skipDuplicates: true
  });

  if (inserted.count === 1) {
    return true;
  }
  if (inserted.count !== 0) throw new RetentionOutcomeReconciliationError();

  const existing = await database.applicationDataRetentionGroupOutcome.findUnique({
    where: {
      runId_conversationId: {
        runId: outcome.runId,
        conversationId: outcome.conversationId
      }
    },
    select: {
      status: true,
      reason: true,
      leadCount: true,
      followUpCount: true,
      internalNoteCount: true,
      activityCount: true
    }
  });

  if (!existing) throw new RetentionOutcomeReconciliationError();

  // Identity is (runId, conversationId). Semantic equivalence is exact status, nullable reason
  // (undefined normalizes to null), and all four counts; generated id and createdAt are excluded.
  // This contract covers persisted fields only and does not imply state-machine reasonCode parity.
  const identical =
    existing.status === outcome.status &&
    existing.reason === reason &&
    existing.leadCount === outcome.leadCount &&
    existing.followUpCount === outcome.followUpCount &&
    existing.internalNoteCount === outcome.internalNoteCount &&
    existing.activityCount === outcome.activityCount;
  if (!identical) throw new RetentionOutcomeConflictError();

  return false;
}
