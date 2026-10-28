import type { AdminSession, Conversation, WhatsappOutboundMessage } from '@prisma/client';

export const RETENTION_PAGE_SIZE = 2_000;
export const RETENTION_AGE_MS = 90 * 24 * 60 * 60 * 1_000;
export const AMBIGUOUS_DELIVERY_MARKER = 'delivery outcome unknown';

export const TERMINAL_LEAD_STATUSES = ['CLOSED', 'NOT_INTERESTED'] as const;
const KNOWN_LEAD_STATUSES = [
  'NEW',
  'CONTACTED',
  'QUALIFIED',
  'IN_PROGRESS',
  'ON_HOLD',
  'CONVERTED',
  ...TERMINAL_LEAD_STATUSES
] as const;
const KNOWN_FOLLOW_UP_STATUSES = ['PENDING', 'COMPLETED', 'CANCELLED'] as const;

export interface RetentionLeadInput {
  id: string;
  status: string;
  closedAt: Date | null;
  followUps: Array<{ status: string; scheduledAt?: Date }>;
  dependentCounts: {
    followUps: number;
    internalNotes: number;
    activities: number;
  };
}

export interface RetentionLeadGroup {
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
}

export function getApplicationDataRetentionCutoff(generatedAt: Date): Date {
  return new Date(generatedAt.getTime() - RETENTION_AGE_MS);
}

export function getLeadRetentionSkipReasons(
  lead: RetentionLeadInput,
  cutoff: Date
): string[] {
  const reasons: string[] = [];
  const knownStatus = (KNOWN_LEAD_STATUSES as readonly string[]).includes(lead.status);
  const isTerminal = (TERMINAL_LEAD_STATUSES as readonly string[]).includes(lead.status);

  if (!knownStatus) {
    reasons.push('unknown_lead_status');
  } else if (!isTerminal) {
    reasons.push('lead_status_not_terminal');
  }

  if (isTerminal && lead.closedAt === null) {
    reasons.push('missing_verified_closed_at');
  } else if (!isTerminal && lead.closedAt !== null) {
    reasons.push('closed_at_inconsistent_with_status');
  } else if (lead.closedAt !== null && Number.isNaN(lead.closedAt.getTime())) {
    reasons.push('invalid_closed_at');
  } else if (isTerminal && lead.closedAt !== null && lead.closedAt >= cutoff) {
    reasons.push('closed_within_90_days');
  }

  if (lead.followUps.some(followUp => followUp.status === 'PENDING')) {
    reasons.push('pending_follow_up');
  }
  if (lead.followUps.some(followUp =>
    !(KNOWN_FOLLOW_UP_STATUSES as readonly string[]).includes(followUp.status)
  )) {
    reasons.push('unknown_follow_up_status');
  }

  return reasons;
}

export function evaluateLeadRetentionGroup(
  conversationId: string,
  leads: RetentionLeadInput[],
  cutoff: Date
): RetentionLeadGroup {
  const skipReasons = new Set<string>();
  if (leads.length === 0) skipReasons.add('no_leads');

  for (const lead of leads) {
    for (const reason of getLeadRetentionSkipReasons(lead, cutoff)) {
      skipReasons.add(reason);
    }
  }

  return {
    conversationId,
    leadIds: leads.map(lead => lead.id),
    leadCount: leads.length,
    eligibleForReview: leads.length > 0 && skipReasons.size === 0,
    skipReasons: [...skipReasons].sort(),
    dependentCounts: leads.reduce((counts, lead) => ({
      followUps: counts.followUps + lead.dependentCounts.followUps,
      internalNotes: counts.internalNotes + lead.dependentCounts.internalNotes,
      activities: counts.activities + lead.dependentCounts.activities
    }), { followUps: 0, internalNotes: 0, activities: 0 })
  };
}

export function isAdminSessionRetentionCandidate(
  row: Pick<AdminSession, 'createdAt' | 'expiresAt' | 'revokedAt'>,
  cutoff: Date,
  generatedAt: Date
): boolean {
  return row.createdAt < cutoff &&
    (row.revokedAt !== null || row.expiresAt <= generatedAt);
}

export function isConversationRetentionCandidate(
  row: Pick<Conversation, 'updatedAt' | 'isCompleted'> & {
    dependencyInventory: unknown;
  },
  cutoff: Date
): boolean {
  return evaluateConversationDeletionEligibility({
    updatedAt: row.updatedAt,
    isCompleted: row.isCompleted,
    cutoff,
    dependencyInventory: row.dependencyInventory
  }).eligibleForFurtherProcessing;
}

export const CONVERSATION_DELETION_ELIGIBILITY_REASONS = [
  'cutoff_not_satisfied',
  'linked_lead_exists',
  'retention_outcome_reference_exists',
  'protected_dependency_exists',
  'dependency_inventory_incomplete_or_unknown',
  'eligible_for_further_processing'
] as const;

export interface ConversationDependencyInventory {
  status: 'complete' | 'incomplete' | 'unknown';
  linkedLeadCount: number | null;
  retentionOutcomeReferenceCount: number | null;
  followUpCount: number | null;
  internalNoteCount: number | null;
  activityCount: number | null;
}

const INVENTORY_KEYS = [
  'status',
  'linkedLeadCount',
  'retentionOutcomeReferenceCount',
  'followUpCount',
  'internalNoteCount',
  'activityCount'
] as const;

const LEAD_COUNT_KEYS = ['followUps', 'notes', 'activities'] as const;

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actualKeys = Object.keys(value).sort();
  return actualKeys.length === keys.length &&
    actualKeys.every((key, index) => key === [...keys].sort()[index]);
}

export type ConversationDeletionEligibilityReason =
  typeof CONVERSATION_DELETION_ELIGIBILITY_REASONS[number];

export interface ConversationDeletionEligibilityInput {
  updatedAt: Date;
  isCompleted: boolean;
  cutoff: Date;
  dependencyInventory?: unknown;
}

export interface ConversationDeletionEligibility {
  eligibleForFurtherProcessing: boolean;
  deletionAuthorized: false;
  reasonCodes: ConversationDeletionEligibilityReason[];
}

function isValidDependencyCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isDependencyInventory(
  value: unknown
): value is ConversationDependencyInventory {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const inventory = value as Record<string, unknown>;
  return hasExactKeys(inventory, INVENTORY_KEYS) &&
    ['complete', 'incomplete', 'unknown'].includes(inventory.status as string);
}

/**
 * Builds the complete Conversation dependency inventory from the Prisma relation
 * counts selected by the report. Missing, malformed, or inconsistent relation data
 * is represented as incomplete rather than silently treated as zero.
 */
export function buildConversationDependencyInventory(
  value: unknown
): ConversationDependencyInventory {
  const unknownInventory: ConversationDependencyInventory = {
    status: 'unknown',
    linkedLeadCount: null,
    retentionOutcomeReferenceCount: null,
    followUpCount: null,
    internalNoteCount: null,
    activityCount: null
  };
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return unknownInventory;
  }

  const row = value as Record<string, unknown>;
  const counts = row._count;
  if (typeof counts !== 'object' || counts === null || Array.isArray(counts) ||
    !Array.isArray(row.leads)) {
    return { ...unknownInventory, status: 'incomplete' };
  }

  const countRecord = counts as Record<string, unknown>;
  if (!hasExactKeys(countRecord, ['leads', 'retentionOutcomes'])) {
    return { ...unknownInventory, status: 'incomplete' };
  }

  const linkedLeadCount = countRecord.leads;
  const retentionOutcomeReferenceCount = countRecord.retentionOutcomes;
  if (!isValidDependencyCount(linkedLeadCount) ||
    !isValidDependencyCount(retentionOutcomeReferenceCount) ||
    linkedLeadCount !== row.leads.length) {
    return {
      ...unknownInventory,
      status: 'incomplete',
      linkedLeadCount: isValidDependencyCount(linkedLeadCount) ? linkedLeadCount : null,
      retentionOutcomeReferenceCount:
        isValidDependencyCount(retentionOutcomeReferenceCount)
          ? retentionOutcomeReferenceCount
          : null
    };
  }

  const dependentCounts = { followUps: 0, notes: 0, activities: 0 };
  for (const leadValue of row.leads) {
    if (typeof leadValue !== 'object' || leadValue === null || Array.isArray(leadValue)) {
      return { ...unknownInventory, status: 'incomplete' };
    }
    const lead = leadValue as Record<string, unknown>;
    const leadCount = lead._count;
    if (typeof leadCount !== 'object' || leadCount === null || Array.isArray(leadCount) ||
      !hasExactKeys(leadCount as Record<string, unknown>, LEAD_COUNT_KEYS)) {
      return { ...unknownInventory, status: 'incomplete' };
    }
    const countsForLead = leadCount as Record<string, unknown>;
    for (const key of LEAD_COUNT_KEYS) {
      const count = countsForLead[key];
      if (!isValidDependencyCount(count)) {
        return { ...unknownInventory, status: 'incomplete' };
      }
      dependentCounts[key] += count;
      if (!Number.isSafeInteger(dependentCounts[key])) {
        return { ...unknownInventory, status: 'incomplete' };
      }
    }
  }

  return {
    status: 'complete',
    linkedLeadCount,
    retentionOutcomeReferenceCount,
    followUpCount: dependentCounts.followUps,
    internalNoteCount: dependentCounts.notes,
    activityCount: dependentCounts.activities
  };
}

export function evaluateConversationDeletionEligibility(
  input: ConversationDeletionEligibilityInput
): ConversationDeletionEligibility {
  const reasons = new Set<ConversationDeletionEligibilityReason>();
  const updatedAt = input.updatedAt instanceof Date ? input.updatedAt.getTime() : Number.NaN;
  const cutoff = input.cutoff instanceof Date ? input.cutoff.getTime() : Number.NaN;

  if (!Number.isFinite(updatedAt) || !Number.isFinite(cutoff) || updatedAt >= cutoff) {
    reasons.add('cutoff_not_satisfied');
  }

  const dependencyInventory = input.dependencyInventory;
  if (!isDependencyInventory(dependencyInventory)) {
    reasons.add('dependency_inventory_incomplete_or_unknown');
    return {
      eligibleForFurtherProcessing: false,
      deletionAuthorized: false,
      reasonCodes: [...reasons]
    };
  }

  const {
    status,
    linkedLeadCount,
    retentionOutcomeReferenceCount,
    followUpCount,
    internalNoteCount,
    activityCount
  } = dependencyInventory;
  const counts = [
    linkedLeadCount,
    retentionOutcomeReferenceCount,
    followUpCount,
    internalNoteCount,
    activityCount
  ];
  const inventoryComplete = status === 'complete' &&
    counts.every(isValidDependencyCount);

  if (!inventoryComplete) {
    reasons.add('dependency_inventory_incomplete_or_unknown');
  }
  if (isValidDependencyCount(linkedLeadCount) && linkedLeadCount > 0) {
    reasons.add('linked_lead_exists');
  }
  if (
    isValidDependencyCount(retentionOutcomeReferenceCount) &&
    retentionOutcomeReferenceCount > 0
  ) {
    reasons.add('retention_outcome_reference_exists');
  }
  if ([followUpCount, internalNoteCount, activityCount].some(
    count => isValidDependencyCount(count) && count > 0
  )) {
    reasons.add('protected_dependency_exists');
  }
  if (linkedLeadCount === 0 &&
    [followUpCount, internalNoteCount, activityCount].some(count => count !== 0)) {
    reasons.add('dependency_inventory_incomplete_or_unknown');
  }

  const eligibleForFurtherProcessing = reasons.size === 0;
  if (eligibleForFurtherProcessing) reasons.add('eligible_for_further_processing');

  return {
    eligibleForFurtherProcessing,
    deletionAuthorized: false,
    reasonCodes: [...reasons]
  };
}

export function isAmbiguousDeliveryError(lastError: string | null): boolean {
  return lastError?.toLowerCase().includes(AMBIGUOUS_DELIVERY_MARKER) ?? false;
}

export function isOutboundMessageRetentionCandidate(
  row: Pick<WhatsappOutboundMessage, 'updatedAt' | 'status' | 'lastError'>,
  cutoff: Date
): boolean {
  return ['sent', 'failed'].includes(row.status) &&
    row.updatedAt < cutoff &&
    !isAmbiguousDeliveryError(row.lastError);
}
