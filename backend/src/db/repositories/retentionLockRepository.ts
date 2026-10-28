import type { Prisma } from '@prisma/client';

type TransactionClient = Prisma.TransactionClient;

export async function lockConversationRetentionGroup(
  transaction: TransactionClient,
  conversationId: string
): Promise<void> {
  await transaction.$executeRaw`
    SELECT pg_advisory_xact_lock(
      hashtextextended(${'application-retention:conversation:' + conversationId}, 0)
    )
  `;
}

export async function lockLeadRetentionGroup(
  transaction: TransactionClient,
  leadId: string
): Promise<string | null> {
  const lead = await transaction.lead.findUnique({
    where: { id: leadId },
    select: { conversationId: true }
  });
  if (!lead) return null;

  await lockConversationRetentionGroup(transaction, lead.conversationId);

  const currentLead = await transaction.lead.findUnique({
    where: { id: leadId },
    select: { conversationId: true }
  });
  return currentLead?.conversationId === lead.conversationId
    ? lead.conversationId
    : null;
}
