import type { AdminSession, Conversation, WhatsappOutboundMessage } from '@prisma/client';

export const RETENTION_PAGE_SIZE = 2_000;
const RETENTION_AGE_MS = 90 * 24 * 60 * 60 * 1_000;
export const AMBIGUOUS_DELIVERY_MARKER = 'delivery outcome unknown';

export function getApplicationDataRetentionCutoff(generatedAt: Date): Date {
  return new Date(generatedAt.getTime() - RETENTION_AGE_MS);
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
  row: Pick<Conversation, 'updatedAt' | 'isCompleted'> & { leadCount: number },
  cutoff: Date
): boolean {
  return row.isCompleted && row.updatedAt < cutoff && row.leadCount === 0;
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
