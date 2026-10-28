import test from 'node:test';
import assert from 'node:assert/strict';
import type { PrismaClient } from '@prisma/client';
import { createApplicationDataRetentionReport } from '../src/maintenance/applicationDataRetentionReport';

const day = 24 * 60 * 60 * 1_000;
const now = new Date('2026-10-18T00:00:00.000Z');
const cutoff = new Date(now.getTime() - 90 * day);

const mutationMethods = [
  'create',
  'update',
  'delete',
  'upsert',
  'createMany',
  'updateMany',
  'deleteMany'
];

function databaseFixture(
  rows: Record<string, unknown[]>,
  pageCalls: Record<string, number> = {}
): PrismaClient {
  const methods = Object.fromEntries(Object.entries(rows).map(([model, modelRows]) => [
    model,
    {
      findMany: async (args: {
        cursor?: Record<string, string>;
        take?: number;
        where?: {
          leads?: { some?: Record<string, never> };
          inboundMessageId?: { in?: string[] };
          OR?: Array<{
            status?: { in?: string[] } | string;
            lastError?: { contains: string; mode: string };
          }>;
        };
      }) => {
        pageCalls[model] = (pageCalls[model] ?? 0) + 1;
        if (model === 'conversation' && args.where?.leads?.some) return [];
        const cursorField = model === 'processedWhatsappMessage' ? 'messageId' : 'id';
        const cursor = args.cursor?.[cursorField];
        let matchedRows = modelRows;
        if (args.where?.inboundMessageId?.in) {
          const wantedIds = new Set(args.where.inboundMessageId.in);
          matchedRows = matchedRows.filter(row =>
            wantedIds.has((row as Record<string, unknown>).inboundMessageId as string)
          );
        }
        if (args.where?.OR) {
          matchedRows = matchedRows.filter(row => args.where?.OR?.some(condition => {
            const item = row as Record<string, unknown>;
            const statusMatches = !condition.status || (
              typeof condition.status === 'string'
                ? item.status === condition.status
                : condition.status.in?.includes(item.status as string) === true
            );
            const errorMatches = !condition.lastError || (
              typeof item.lastError === 'string' &&
              item.lastError.toLowerCase().includes(condition.lastError.contains.toLowerCase())
            );
            return statusMatches && errorMatches;
          }));
        }
        const pageCursor = cursor
          ? matchedRows.findIndex(row => (row as Record<string, unknown>)[cursorField] === cursor) + 1
          : 0;
        const page = matchedRows.slice(pageCursor, pageCursor + (args.take ?? matchedRows.length));
        return model === 'conversation'
          ? page.map(row => {
            const conversation = row as Record<string, unknown>;
            return Object.hasOwn(conversation, 'leads')
              ? conversation
              : { ...conversation, leads: [] };
          })
          : page;
      }
    }
  ]));
  for (const model of Object.values(methods)) {
    for (const method of mutationMethods) {
      Object.assign(model, {
        [method]: () => {
          throw new Error(`Unexpected Prisma mutation method called: ${method}`);
        }
      });
    }
  }
  return Object.assign(methods, {
    $executeRaw: () => { throw new Error('Unexpected Prisma raw-write method called: $executeRaw'); },
    $executeRawUnsafe: () => { throw new Error('Unexpected Prisma raw-write method called: $executeRawUnsafe'); },
    $queryRaw: () => { throw new Error('Unexpected Prisma raw-query method called: $queryRaw'); },
    $queryRawUnsafe: () => { throw new Error('Unexpected Prisma raw-query method called: $queryRawUnsafe'); }
  }) as unknown as PrismaClient;
}

test('reports old revoked admin sessions as candidates', async () => {
  const database = databaseFixture({
    adminSession: [
      { id: 'revoked-old', createdAt: new Date(cutoff.getTime() - day), expiresAt: now, revokedAt: new Date(cutoff.getTime() - 1) }
    ],
    conversation: [],
    lead: [],
    followUp: [],
    internalNote: [],
    activity: [],
    processedWhatsappMessage: [],
    whatsappOutboundMessage: []
  });

  const report = await createApplicationDataRetentionReport(database, now);
  assert.deepStrictEqual(report.models.adminSessions, {
    total: 1,
    eligibleCandidatesForReview: 1,
    excluded: 0
  });
});

test('reports old completed and incomplete conversations but excludes recent, exact-cutoff, and lead-linked conversations', async () => {
  const database = databaseFixture({
    adminSession: [
      { id: 'expired-old', createdAt: new Date(cutoff.getTime() - day), expiresAt: new Date(cutoff), revokedAt: null },
      { id: 'active-old', createdAt: new Date(cutoff.getTime() - day), expiresAt: new Date(now.getTime() + day), revokedAt: null },
      { id: 'revoked-recent', createdAt: new Date(now), expiresAt: new Date(now), revokedAt: now }
    ],
    conversation: [
      { id: 'completed-old-no-lead', updatedAt: new Date(cutoff.getTime() - 1), isCompleted: true, _count: { leads: 0, retentionOutcomes: 0 } },
      { id: 'completed-recent', updatedAt: now, isCompleted: true, _count: { leads: 0, retentionOutcomes: 4 } },
      { id: 'incomplete-old', updatedAt: new Date(cutoff.getTime() - day), isCompleted: false, _count: { leads: 0, retentionOutcomes: 3 } },
      {
        id: 'completed-old-with-lead',
        updatedAt: new Date(cutoff.getTime() - day),
        isCompleted: true,
        leads: [{ _count: { followUps: 0, notes: 0, activities: 0 } }],
        _count: { leads: 1, retentionOutcomes: 20 }
      },
      { id: 'completed-exact-cutoff', updatedAt: cutoff, isCompleted: true, _count: { leads: 0, retentionOutcomes: 30 } },
      { id: 'incomplete-recent', updatedAt: now, isCompleted: false, _count: { leads: 0, retentionOutcomes: 5 } },
      {
        id: 'incomplete-inventory-old',
        updatedAt: new Date(cutoff.getTime() - day),
        isCompleted: false,
        leads: null,
        _count: { leads: 0, retentionOutcomes: 0 }
      }
    ],
    lead: [{ id: 'lead-old' }],
    followUp: [{ id: 'follow-up' }],
    internalNote: [{ id: 'note' }],
    activity: [{ id: 'activity' }],
    processedWhatsappMessage: [],
    whatsappOutboundMessage: []
  });

  const report = await createApplicationDataRetentionReport(database, now);
  assert.deepStrictEqual(report.models.adminSessions, {
    total: 3,
    eligibleCandidatesForReview: 1,
    excluded: 2
  });
  assert.deepStrictEqual(report.models.conversations, {
    total: 7,
    eligibleCandidatesForReview: 1,
    excluded: 6,
    dependencyInventoryIncompleteCount: 1,
    retentionOutcomeDependencyWarning: {
      referenceCount: 3,
      deletionApproved: false,
      message: 'Dependency references require review; this warning is not approval for deletion.'
    }
  });
  assert.strictEqual(report.models.leads.eligibleCandidatesForReview, 0);
  assert.strictEqual(report.models.leads.excluded, 1);
  assert.strictEqual(report.models.followUps.eligibleCandidatesForReview, 0);
  assert.strictEqual(report.models.internalNotes.eligibleCandidatesForReview, 0);
  assert.strictEqual(report.models.activities.eligibleCandidatesForReview, 0);
});

test('excludes incomplete inbound work, unresolved outbound delivery, and ambiguous outcomes', async () => {
  const database = databaseFixture({
    adminSession: [],
    conversation: [],
    lead: [],
    followUp: [],
    internalNote: [],
    activity: [],
    processedWhatsappMessage: [
      { messageId: 'old-completed', processedAt: new Date(cutoff.getTime() - day), status: 'COMPLETED' },
      { messageId: 'ambiguous-inbound', processedAt: new Date(cutoff.getTime() - day), status: 'COMPLETED' },
      { messageId: 'old-pending', processedAt: new Date(cutoff.getTime() - day), status: 'PENDING' },
      { messageId: 'old-processing', processedAt: new Date(cutoff.getTime() - day), status: 'PROCESSING' },
      { messageId: 'old-failed', processedAt: new Date(cutoff.getTime() - day), status: 'FAILED' }
    ],
    whatsappOutboundMessage: [
      { id: 'pending', inboundMessageId: 'old-completed', status: 'pending', updatedAt: new Date(cutoff.getTime() - day), lastError: null },
      { id: 'retryable', inboundMessageId: 'retryable-inbound', status: 'retryable', updatedAt: new Date(cutoff.getTime() - day), lastError: null },
      { id: 'sending', inboundMessageId: 'sending-inbound', status: 'sending', updatedAt: new Date(cutoff.getTime() - day), lastError: null },
      { id: 'ambiguous', inboundMessageId: 'ambiguous-inbound', status: 'failed', updatedAt: new Date(cutoff.getTime() - day), lastError: 'DELIVERY OUTCOME UNKNOWN; automatic retry stopped; operator reconciliation required' },
      { id: 'old-sent', inboundMessageId: 'old-sent-inbound', status: 'sent', updatedAt: new Date(cutoff.getTime() - day), lastError: null },
      { id: 'old-failed', inboundMessageId: 'old-failed-inbound', status: 'failed', updatedAt: new Date(cutoff.getTime() - day), lastError: 'provider rejected' },
      { id: 'recent-failed', inboundMessageId: 'recent-inbound', status: 'failed', updatedAt: now, lastError: 'provider rejected' }
    ]
  });

  const report = await createApplicationDataRetentionReport(database, now);
  assert.deepStrictEqual(report.models.processedWhatsappMessages, {
    total: 5,
    eligibleCandidatesForReview: 0,
    excluded: 5
  });
  assert.deepStrictEqual(report.models.whatsappOutboundMessages, {
    total: 7,
    eligibleCandidatesForReview: 2,
    excluded: 5
  });
});

test('excludes old completed inbound records even when no outbound message matches', async () => {
  const database = databaseFixture({
    adminSession: [],
    conversation: [],
    lead: [],
    followUp: [],
    internalNote: [],
    activity: [],
    processedWhatsappMessage: [
      { messageId: 'old-completed-no-outbound', processedAt: new Date(cutoff.getTime() - day), status: 'COMPLETED' },
      { messageId: 'recent-completed', processedAt: now, status: 'COMPLETED' }
    ],
    whatsappOutboundMessage: [
      { id: 'recent-sent', inboundMessageId: 'recent-sent-inbound', status: 'sent', updatedAt: now, lastError: null }
    ]
  });

  const report = await createApplicationDataRetentionReport(database, now);
  assert.deepStrictEqual(report.models.processedWhatsappMessages, {
    total: 2,
    eligibleCandidatesForReview: 0,
    excluded: 2
  });
  assert.strictEqual(report.models.whatsappOutboundMessages.eligibleCandidatesForReview, 0);
});

test('reports zero totals and candidates for an empty dataset', async () => {
  const database = databaseFixture({
    adminSession: [],
    conversation: [],
    lead: [],
    followUp: [],
    internalNote: [],
    activity: [],
    processedWhatsappMessage: [],
    whatsappOutboundMessage: []
  });

  const report = await createApplicationDataRetentionReport(database, now);
  for (const counts of Object.values(report.models)) {
    assert.deepStrictEqual(counts, {
      total: 0,
      eligibleCandidatesForReview: 0,
      excluded: 0,
      ...(counts === report.models.conversations
        ? {
          dependencyInventoryIncompleteCount: 0,
          retentionOutcomeDependencyWarning: {
            referenceCount: 0,
            deletionApproved: false,
            message: 'Dependency references require review; this warning is not approval for deletion.'
          }
        }
        : {})
    });
  }
});

test('uses a strict 90-day UTC cutoff for just-newer, exact, and just-older records', async () => {
  const exactCutoff = cutoff;
  const justNewer = new Date(exactCutoff.getTime() + 1);
  const justOlder = new Date(exactCutoff.getTime() - 1);
  const database = databaseFixture({
    adminSession: [
      { id: 'just-newer', createdAt: justNewer, expiresAt: now, revokedAt: now },
      { id: 'exact-cutoff', createdAt: exactCutoff, expiresAt: now, revokedAt: now },
      { id: 'just-older', createdAt: justOlder, expiresAt: now, revokedAt: now }
    ],
    conversation: [
      { id: 'conversation-newer', updatedAt: justNewer, isCompleted: true, _count: { leads: 0, retentionOutcomes: 0 } },
      { id: 'conversation-exact', updatedAt: exactCutoff, isCompleted: true, _count: { leads: 0, retentionOutcomes: 0 } },
      { id: 'conversation-older-completed', updatedAt: justOlder, isCompleted: true, _count: { leads: 0, retentionOutcomes: 2 } },
      { id: 'conversation-older-incomplete', updatedAt: justOlder, isCompleted: false, _count: { leads: 0, retentionOutcomes: 0 } },
      {
        id: 'conversation-older-with-lead',
        updatedAt: justOlder,
        isCompleted: false,
        leads: [{ _count: { followUps: 0, notes: 0, activities: 0 } }],
        _count: { leads: 1, retentionOutcomes: 10 }
      }
    ],
    lead: [],
    followUp: [],
    internalNote: [],
    activity: [],
    processedWhatsappMessage: [],
    whatsappOutboundMessage: [
      { id: 'outbound-newer', updatedAt: justNewer, status: 'sent', lastError: null },
      { id: 'outbound-exact', updatedAt: exactCutoff, status: 'sent', lastError: null },
      { id: 'outbound-older', updatedAt: justOlder, status: 'sent', lastError: null }
    ]
  });

  const report = await createApplicationDataRetentionReport(database, now);
  assert.strictEqual(report.cutoff, exactCutoff.toISOString());
  assert.strictEqual(report.models.adminSessions.eligibleCandidatesForReview, 1);
  assert.strictEqual(report.models.conversations.eligibleCandidatesForReview, 1);
  assert.strictEqual(report.models.conversations.retentionOutcomeDependencyWarning.referenceCount, 2);
  assert.strictEqual(report.models.whatsappOutboundMessages.eligibleCandidatesForReview, 1);
});

test('aggregates dependency warning references once across conversation pagination', async () => {
  const conversations = Array.from({ length: 2_001 }, (_, index) => ({
    id: `conversation-${String(index).padStart(4, '0')}`,
    updatedAt: new Date(cutoff.getTime() - 1),
    isCompleted: index % 2 === 0,
    leads: index === 1_999
    ? [{ _count: { followUps: 0, notes: 0, activities: 0 } }]
    : [],
    _count: {
    leads: index === 1_999 ? 1 : 0,
    retentionOutcomes: index === 0 ? 2 : index === 1_999 ? 100 : index === 2_000 ? 3 : 0
    }
  }));
  const pageCalls: Record<string, number> = {};
  const database = databaseFixture({
    adminSession: [],
    conversation: conversations,
    lead: [],
    followUp: [],
    internalNote: [],
    activity: [],
    processedWhatsappMessage: [],
    whatsappOutboundMessage: []
  }, pageCalls);

  const report = await createApplicationDataRetentionReport(database, now);

  assert.strictEqual(pageCalls.conversation, 2);
  assert.strictEqual(report.models.conversations.total, 2_001);
  assert.strictEqual(report.models.conversations.eligibleCandidatesForReview, 1_998);
  assert.strictEqual(report.models.conversations.retentionOutcomeDependencyWarning.referenceCount, 5);
  assert.strictEqual(report.models.conversations.retentionOutcomeDependencyWarning.deletionApproved, false);
});

test('calculates the 90-day threshold from the UTC instant across date boundaries', async () => {
  const emptyRows = {
    adminSession: [],
    conversation: [],
    lead: [],
    followUp: [],
    internalNote: [],
    activity: [],
    processedWhatsappMessage: [],
    whatsappOutboundMessage: []
  };
  const reportAtMonthBoundary = await createApplicationDataRetentionReport(
    databaseFixture(emptyRows),
    new Date('2027-01-01T00:30:00.000Z')
  );
  const reportAcrossLeapDay = await createApplicationDataRetentionReport(
    databaseFixture(emptyRows),
    new Date('2024-05-31T23:30:00.000Z')
  );
  const reportWithEquivalentOffset = await createApplicationDataRetentionReport(
    databaseFixture(emptyRows),
    new Date('2026-10-18T02:00:00.000+02:00')
  );

  assert.strictEqual(reportAtMonthBoundary.cutoff, '2026-10-03T00:30:00.000Z');
  assert.strictEqual(reportAcrossLeapDay.cutoff, '2024-03-02T23:30:00.000Z');
  assert.strictEqual(reportWithEquivalentOffset.cutoff, cutoff.toISOString());
});

test('paginates beyond the report page size and counts rows on both pages', async () => {
  const pageCalls: Record<string, number> = {};
  const adminSessions = Array.from({ length: 2_001 }, (_, index) => ({
    id: `session-${String(index).padStart(4, '0')}`,
    createdAt: new Date(cutoff.getTime() - day),
    expiresAt: new Date(cutoff),
    revokedAt: null
  }));
  const database = databaseFixture({
    adminSession: adminSessions,
    conversation: [],
    lead: [],
    followUp: [],
    internalNote: [],
    activity: [],
    processedWhatsappMessage: [],
    whatsappOutboundMessage: []
  }, pageCalls);

  const report = await createApplicationDataRetentionReport(database, now);
  assert.deepStrictEqual(report.models.adminSessions, {
    total: 2_001,
    eligibleCandidatesForReview: 2_001,
    excluded: 0
  });
  assert.strictEqual(pageCalls.adminSession, 2);
});

test('never invokes Prisma mutation or raw-query methods', async () => {
  const database = databaseFixture({
    adminSession: [],
    conversation: [],
    lead: [],
    followUp: [],
    internalNote: [],
    activity: [],
    processedWhatsappMessage: [],
    whatsappOutboundMessage: []
  });

  await assert.doesNotReject(createApplicationDataRetentionReport(database, now));
});
