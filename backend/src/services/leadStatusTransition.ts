import { LeadStatus } from '@prisma/client';

const terminalStatuses: readonly LeadStatus[] = [
  LeadStatus.CLOSED,
  LeadStatus.NOT_INTERESTED
];

export function getClosedAtForLeadStatusTransition(
  previousStatus: LeadStatus,
  nextStatus: LeadStatus,
  previousClosedAt: Date | null,
  changedAt: Date
): Date | null {
  if (!terminalStatuses.includes(nextStatus)) return null;
  if (terminalStatuses.includes(previousStatus)) return previousClosedAt;
  return changedAt;
}
