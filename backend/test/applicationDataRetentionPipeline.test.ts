import test from 'node:test';
import assert from 'node:assert/strict';
import { LeadStatus } from '@prisma/client';
import {
  buildConversationDependencyInventory,
  evaluateLeadRetentionGroup,
  evaluateConversationDeletionEligibility,
  getLeadRetentionSkipReasons
} from '../src/maintenance/applicationDataRetentionPolicy';
import { getClosedAtForLeadStatusTransition } from '../src/services/leadStatusTransition';
import {
  claimMonthlyRetentionRun,
  recordRetentionGroupOutcome,
  RetentionOutcomeConflictError,
  RetentionOutcomeReconciliationError
} from '../src/db/repositories/applicationDataRetentionLedgerRepository';
import type { RetentionGroupOutcomeInput } from '../src/db/repositories/applicationDataRetentionLedgerRepository';
import { createLeadRetentionGroupReport } from '../src/maintenance/applicationDataRetentionReport';
import type { PrismaClient } from '@prisma/client';

const generatedAt = new Date('2026-10-18T00:00:00.000Z');
const cutoff = new Date(generatedAt.getTime() - 90 * 24 * 60 * 60 * 1_000);
const completeConversationInventory = (
  overrides: Partial<{
    linkedLeadCount: number | null;
    retentionOutcomeReferenceCount: number | null;
    followUpCount: number | null;
    internalNoteCount: number | null;
    activityCount: number | null;
  }> = {}
) => ({
  status: 'complete' as const,
  linkedLeadCount: 0,
  retentionOutcomeReferenceCount: 0,
  followUpCount: 0,
  internalNoteCount: 0,
  activityCount: 0,
  ...overrides
});
const eligibleLead = {
  id: 'lead-1',
  status: 'CLOSED',
  closedAt: new Date(cutoff.getTime() - 1),
  followUps: [],
  dependentCounts: { followUps: 0, internalNotes: 0, activities: 0 }
};

const retentionOutcomeInput: RetentionGroupOutcomeInput = {
  runId: 'run-id',
  conversationId: 'conversation-id',
  status: 'BLOCKED',
  reason: 'linked_lead_exists',
  leadCount: 1,
  followUpCount: 2,
  internalNoteCount: 3,
  activityCount: 4
};

function retentionOutcomeDatabase(existing?: RetentionGroupOutcomeInput) {
  let stored: RetentionGroupOutcomeInput | null =
    existing ? { ...existing, reason: existing.reason ?? null } : null;
  return {
    database: {
      applicationDataRetentionGroupOutcome: {
        createMany: async ({ data }: {
          data: RetentionGroupOutcomeInput;
          skipDuplicates: boolean;
        }) => {
          if (stored) return { count: 0 };
          stored = { ...data, reason: data.reason ?? null };
          return { count: 1 };
        },
        findUnique: async () => stored
      }
    } as unknown as PrismaClient,
    getStored: () => stored
  };
}

test('closedAt follows terminal, repeated, reopened, and re-closed transitions', () => {
  const firstClose = new Date('2026-01-01T00:00:00.000Z');
  const secondClose = new Date('2026-02-01T00:00:00.000Z');

  assert.strictEqual(
    getClosedAtForLeadStatusTransition(LeadStatus.NEW, LeadStatus.CLOSED, null, firstClose),
    firstClose
  );
  assert.strictEqual(
    getClosedAtForLeadStatusTransition(LeadStatus.CLOSED, LeadStatus.CLOSED, firstClose, secondClose),
    firstClose
  );
  assert.strictEqual(
    getClosedAtForLeadStatusTransition(
      LeadStatus.CLOSED,
      LeadStatus.NOT_INTERESTED,
      firstClose,
      secondClose
    ),
    firstClose
  );
  assert.strictEqual(
    getClosedAtForLeadStatusTransition(LeadStatus.CLOSED, LeadStatus.CONTACTED, firstClose, secondClose),
    null
  );
  assert.strictEqual(
    getClosedAtForLeadStatusTransition(LeadStatus.CONTACTED, LeadStatus.NOT_INTERESTED, null, secondClose),
    secondClose
  );
});

test('strict eligibility rejects legacy, inconsistent, recent, and exactly-at-cutoff Leads', () => {
  const reasonsFor = (overrides: Partial<typeof eligibleLead>) => getLeadRetentionSkipReasons({
    ...eligibleLead,
    ...overrides
  }, cutoff);

  assert.ok(reasonsFor({ closedAt: null }).includes('missing_verified_closed_at'));
  assert.ok(reasonsFor({ closedAt: cutoff }).includes('closed_within_90_days'));
  assert.ok(reasonsFor({ closedAt: new Date(cutoff.getTime() + 1) }).includes('closed_within_90_days'));
  assert.ok(reasonsFor({ status: 'IN_PROGRESS', closedAt: eligibleLead.closedAt })
    .includes('closed_at_inconsistent_with_status'));
  assert.ok(reasonsFor({ status: 'UNKNOWN' }).includes('unknown_lead_status'));
});

test('pending future and overdue follow-ups block, completed and cancelled do not', () => {
  for (const scheduledAt of [
    new Date('2027-01-01T00:00:00.000Z'),
    new Date('2020-01-01T00:00:00.000Z')
  ]) {
    const reasons = getLeadRetentionSkipReasons({
      ...eligibleLead,
      followUps: [{ status: 'PENDING', scheduledAt }]
    }, cutoff);
    assert.ok(reasons.includes('pending_follow_up'));
  }

  for (const status of ['COMPLETED', 'CANCELLED']) {
    assert.deepStrictEqual(getLeadRetentionSkipReasons({
      ...eligibleLead,
      followUps: [{ status }]
    }, cutoff), []);
  }
  assert.ok(getLeadRetentionSkipReasons({
    ...eligibleLead,
    followUps: [{ status: 'UNRECOGNIZED' }]
  }, cutoff).includes('unknown_follow_up_status'));
});

test('a Conversation group is eligible only when every Lead qualifies and counts aggregate', () => {
  const eligible = evaluateLeadRetentionGroup('conversation-1', [
    eligibleLead,
    {
      ...eligibleLead,
      id: 'lead-2',
      dependentCounts: { followUps: 2, internalNotes: 3, activities: 4 }
    }
  ], cutoff);
  assert.strictEqual(eligible.eligibleForReview, true);
  assert.deepStrictEqual(eligible.leadIds, ['lead-1', 'lead-2']);
  assert.deepStrictEqual(eligible.dependentCounts, {
    followUps: 2,
    internalNotes: 3,
    activities: 4
  });

  const retained = evaluateLeadRetentionGroup('conversation-1', [
    eligibleLead,
    { ...eligibleLead, id: 'active-lead', status: 'IN_PROGRESS', closedAt: null }
  ], cutoff);
  assert.strictEqual(retained.eligibleForReview, false);
  assert.ok(retained.skipReasons.includes('lead_status_not_terminal'));
});

test('Conversation deletion evaluation allows an old incomplete no-Lead row for further processing only', () => {
  const result = evaluateConversationDeletionEligibility({
    updatedAt: new Date(cutoff.getTime() - 1),
    isCompleted: false,
    cutoff,
    dependencyInventory: completeConversationInventory()
  });

  assert.deepStrictEqual(result, {
    eligibleForFurtherProcessing: true,
    deletionAuthorized: false,
    reasonCodes: ['eligible_for_further_processing']
  });
});

test('Conversation deletion evaluation fails closed at the cutoff boundary', () => {
  const result = evaluateConversationDeletionEligibility({
    updatedAt: cutoff,
    isCompleted: true,
    cutoff,
    dependencyInventory: completeConversationInventory()
  });

  assert.strictEqual(result.eligibleForFurtherProcessing, false);
  assert.strictEqual(result.deletionAuthorized, false);
  assert.deepStrictEqual(result.reasonCodes, ['cutoff_not_satisfied']);
});

test('Conversation deletion evaluation rejects recent Conversations before the cutoff', () => {
  const result = evaluateConversationDeletionEligibility({
    updatedAt: new Date(cutoff.getTime() + 1),
    isCompleted: false,
    cutoff,
    dependencyInventory: completeConversationInventory()
  });

  assert.deepStrictEqual(result.reasonCodes, ['cutoff_not_satisfied']);
  assert.strictEqual(result.deletionAuthorized, false);
});

test('Conversation deletion evaluation retains rows with linked Leads or retention outcomes', () => {
  const baseInput = {
    updatedAt: new Date(cutoff.getTime() - 1),
    isCompleted: false,
    cutoff
  };
  const withLead = evaluateConversationDeletionEligibility({
    ...baseInput,
    dependencyInventory: completeConversationInventory({ linkedLeadCount: 1 })
  });
  const withOutcome = evaluateConversationDeletionEligibility({
    ...baseInput,
    dependencyInventory: completeConversationInventory({ retentionOutcomeReferenceCount: 1 })
  });

  assert.deepStrictEqual(withLead.reasonCodes, ['linked_lead_exists']);
  assert.deepStrictEqual(withOutcome.reasonCodes, ['retention_outcome_reference_exists']);
  assert.strictEqual(withLead.deletionAuthorized, false);
  assert.strictEqual(withOutcome.deletionAuthorized, false);
});

test('Conversation deletion evaluation retains protected and unknown dependencies', () => {
  const baseInput = {
    updatedAt: new Date(cutoff.getTime() - 1),
    isCompleted: false,
    cutoff
  };
  const withOtherDependency = evaluateConversationDeletionEligibility({
    ...baseInput,
    dependencyInventory: completeConversationInventory({ activityCount: 1 })
  });
  const withUnknownInventory = evaluateConversationDeletionEligibility({
    ...baseInput,
    dependencyInventory: { ...completeConversationInventory(), status: 'unknown' }
  });
  const withMissingCount = evaluateConversationDeletionEligibility({
    ...baseInput,
    dependencyInventory: completeConversationInventory({ retentionOutcomeReferenceCount: null })
  });
  const withMissingInventory = evaluateConversationDeletionEligibility({
    ...baseInput
  });
  const withNullInventory = evaluateConversationDeletionEligibility({
    ...baseInput,
    dependencyInventory: null
  } as unknown as Parameters<typeof evaluateConversationDeletionEligibility>[0]);
  const withMalformedInventory = evaluateConversationDeletionEligibility({
    ...baseInput,
    dependencyInventory: 'complete'
  } as unknown as Parameters<typeof evaluateConversationDeletionEligibility>[0]);

  assert.deepStrictEqual([...withOtherDependency.reasonCodes].sort(), [
    'dependency_inventory_incomplete_or_unknown',
    'protected_dependency_exists'
  ].sort());
  assert.deepStrictEqual(
    withUnknownInventory.reasonCodes,
    ['dependency_inventory_incomplete_or_unknown']
  );
  assert.deepStrictEqual(
    withMissingCount.reasonCodes,
    ['dependency_inventory_incomplete_or_unknown']
  );
  for (const result of [
    withOtherDependency,
    withUnknownInventory,
    withMissingCount,
    withMissingInventory,
    withNullInventory,
    withMalformedInventory
  ]) {
    assert.strictEqual(result.deletionAuthorized, false);
  }
});

test('Conversation dependency inventory totals all schema-linked records and rejects incomplete reads', () => {
  const complete = buildConversationDependencyInventory({
    _count: { leads: 2, retentionOutcomes: 1 },
    leads: [
      {
        status: 'CLOSED',
        closedAt: new Date(cutoff.getTime() - 1),
        _count: { followUps: 2, notes: 1, activities: 3 }
      },
      {
        status: 'IN_PROGRESS',
        closedAt: null,
        _count: { followUps: 4, notes: 5, activities: 6 }
      }
    ]
  });
  assert.deepStrictEqual(complete, {
    status: 'complete',
    linkedLeadCount: 2,
    retentionOutcomeReferenceCount: 1,
    followUpCount: 6,
    internalNoteCount: 6,
    activityCount: 9
  });
  const leadLinkedDecision = evaluateConversationDeletionEligibility({
    updatedAt: new Date(cutoff.getTime() - 1),
    isCompleted: false,
    cutoff,
    dependencyInventory: complete
  });
  assert.ok(leadLinkedDecision.reasonCodes.includes('linked_lead_exists'));
  assert.strictEqual(leadLinkedDecision.eligibleForFurtherProcessing, false);

  const incompleteRows = [
    undefined,
    { _count: { leads: 1, retentionOutcomes: 0 }, leads: [] },
    {
      _count: { leads: 1, retentionOutcomes: 0 },
      leads: [{ _count: { followUps: 0, notes: null, activities: 0 } }]
    },
    {
      _count: { leads: 0, retentionOutcomes: 0, unknownRelation: 0 },
      leads: []
    }
  ];
  for (const row of incompleteRows) {
    assert.notStrictEqual(buildConversationDependencyInventory(row).status, 'complete');
  }
});

test('Conversation evaluator blocks descendant dependencies and malformed inventory shapes', () => {
  const baseInput = {
    updatedAt: new Date(cutoff.getTime() - 1),
    isCompleted: false,
    cutoff
  };
  for (const field of ['followUpCount', 'internalNoteCount', 'activityCount'] as const) {
    const result = evaluateConversationDeletionEligibility({
      ...baseInput,
      dependencyInventory: completeConversationInventory({ [field]: 1 })
    });
    assert.strictEqual(result.eligibleForFurtherProcessing, false);
    assert.strictEqual(result.deletionAuthorized, false);
    assert.ok(result.reasonCodes.includes('protected_dependency_exists'));
  }

  const withUnknownField = evaluateConversationDeletionEligibility({
    ...baseInput,
    dependencyInventory: {
      ...completeConversationInventory(),
      untrackedDependencyCount: 0
    }
  });
  assert.deepStrictEqual(withUnknownField.reasonCodes, [
    'dependency_inventory_incomplete_or_unknown'
  ]);
});

test('Conversation deletion evaluation rejects invalid dependency counts', () => {
  const invalidCounts = [-1, 0.5, Number.NaN, Number.POSITIVE_INFINITY];
  for (const invalidCount of invalidCounts) {
    const result = evaluateConversationDeletionEligibility({
      updatedAt: new Date(cutoff.getTime() - 1),
      isCompleted: false,
      cutoff,
      dependencyInventory: completeConversationInventory({ linkedLeadCount: invalidCount })
    });

    assert.deepStrictEqual(result.reasonCodes, ['dependency_inventory_incomplete_or_unknown']);
    assert.strictEqual(result.eligibleForFurtherProcessing, false);
    assert.strictEqual(result.deletionAuthorized, false);
  }
});

test('Conversation deletion evaluation fails closed when status contradicts dependency counts', () => {
  const result = evaluateConversationDeletionEligibility({
    updatedAt: new Date(cutoff.getTime() - 1),
    isCompleted: false,
    cutoff,
    dependencyInventory: {
      ...completeConversationInventory({ linkedLeadCount: 1 }),
      status: 'incomplete'
    }
  });

  assert.deepStrictEqual(result.reasonCodes, [
    'dependency_inventory_incomplete_or_unknown',
    'linked_lead_exists'
  ]);
  assert.strictEqual(result.eligibleForFurtherProcessing, false);
  assert.strictEqual(result.deletionAuthorized, false);
});

test('group dry-run reports IDs and counts without personal data', async () => {
  const database = {
    conversation: {
      findMany: async () => [{
        id: 'conversation-id',
        leads: [{
          id: 'lead-id',
          status: 'CLOSED',
          closedAt: eligibleLead.closedAt,
          followUps: [],
          _count: { followUps: 1, notes: 2, activities: 3 }
        }]
      }]
    }
  } as unknown as PrismaClient;

  const report = await createLeadRetentionGroupReport(database, cutoff);
  assert.strictEqual(report.eligibleGroupsForReview, 1);
  assert.deepStrictEqual(report.groups[0].dependentCounts, {
    followUps: 1,
    internalNotes: 2,
    activities: 3
  });
  assert.doesNotMatch(JSON.stringify(report), /name|email|phone|answer|secret/i);
});

test('monthly run and group ledger reject duplicate keys', async () => {
  const monthKeys = new Set<string>();
  const outcomes = new Map<string, RetentionGroupOutcomeInput>();
  const database = {
    applicationDataRetentionRun: {
      create: async ({ data }: { data: { monthKey: string } }) => {
        if (monthKeys.has(data.monthKey)) throw { code: 'P2002', meta: { target: ['month_key'] } };
        monthKeys.add(data.monthKey);
        return { id: 'run-id' };
      }
    },
    applicationDataRetentionGroupOutcome: {
      createMany: async ({ data }: { data: RetentionGroupOutcomeInput }) => {
        const key = `${data.runId}:${data.conversationId}`;
        if (outcomes.has(key)) return { count: 0 };
        outcomes.set(key, { ...data, reason: data.reason ?? null });
        return { count: 1 };
      },
      findUnique: async ({ where }: {
        where: { runId_conversationId: { runId: string; conversationId: string } };
      }) => outcomes.get(`${where.runId_conversationId.runId}:${where.runId_conversationId.conversationId}`) ?? null
    }
  } as unknown as PrismaClient;

  const claim = {
    monthKey: '2026-10',
    scheduledAt: generatedAt,
    generatedAt,
    cutoff
  };
  assert.deepStrictEqual(await claimMonthlyRetentionRun(database, claim), {
    claimed: true,
    runId: 'run-id'
  });
  assert.deepStrictEqual(await claimMonthlyRetentionRun(database, claim), {
    claimed: false,
    runId: null
  });

  const outcome = {
    runId: 'run-id',
    conversationId: 'conversation-id',
    status: 'SKIPPED',
    leadCount: 1,
    followUpCount: 0,
    internalNoteCount: 0,
    activityCount: 0
  };
  assert.strictEqual(await recordRetentionGroupOutcome(database, outcome), true);
  assert.strictEqual(await recordRetentionGroupOutcome(database, outcome), false);

  const unrelatedUniqueFailure = {
    applicationDataRetentionRun: {
      create: async () => {
        throw { code: 'P2002', meta: { target: ['id'] } };
      }
    }
  } as unknown as PrismaClient;
  await assert.rejects(
    claimMonthlyRetentionRun(unrelatedUniqueFailure, claim),
    error => (error as { code?: string }).code === 'P2002'
  );
});

test('retention outcome ledger treats an exact persisted semantic match as an idempotent duplicate', async () => {
  const fixture = retentionOutcomeDatabase(retentionOutcomeInput);

  assert.strictEqual(
    await recordRetentionGroupOutcome(fixture.database, retentionOutcomeInput),
    false
  );
});

test('retention outcome ledger treats omitted and null persisted reasons as equivalent', async () => {
  const { reason: _reason, ...outcomeWithoutReason } = retentionOutcomeInput;
  const fixture = retentionOutcomeDatabase({
    ...outcomeWithoutReason,
    reason: null
  });

  assert.strictEqual(
    await recordRetentionGroupOutcome(fixture.database, outcomeWithoutReason),
    false
  );
  assert.strictEqual(fixture.getStored()?.reason, null);
});

test('retention outcome ledger rejects a status mismatch', async () => {
  const fixture = retentionOutcomeDatabase({
    ...retentionOutcomeInput,
    status: 'FAILED'
  });

  await assert.rejects(
    recordRetentionGroupOutcome(fixture.database, retentionOutcomeInput),
    RetentionOutcomeConflictError
  );
});

test('retention outcome ledger rejects a reason mismatch', async () => {
  const fixture = retentionOutcomeDatabase({
    ...retentionOutcomeInput,
    reason: 'protected_dependency_exists'
  });

  await assert.rejects(
    recordRetentionGroupOutcome(fixture.database, retentionOutcomeInput),
    RetentionOutcomeConflictError
  );
});

test('retention outcome ledger rejects each dependency-count mismatch', async () => {
  const countFields = [
    'leadCount',
    'followUpCount',
    'internalNoteCount',
    'activityCount'
  ] as const;

  for (const field of countFields) {
    const fixture = retentionOutcomeDatabase({
      ...retentionOutcomeInput,
      [field]: retentionOutcomeInput[field] + 1
    });
    await assert.rejects(
      recordRetentionGroupOutcome(fixture.database, retentionOutcomeInput),
      RetentionOutcomeConflictError,
      `${field} mismatch must conflict`
    );
  }
});

test('retention outcome ledger does not swallow unrelated uniqueness errors', async () => {
  const uniqueError = { code: 'P2002', meta: { target: ['some_other_unique_field'] } };
  const database = {
    applicationDataRetentionGroupOutcome: {
      createMany: async () => { throw uniqueError; }
    }
  } as unknown as PrismaClient;

  await assert.rejects(
    recordRetentionGroupOutcome(database, retentionOutcomeInput),
    error => error === uniqueError
  );
});

test('retention outcome ledger fails reconciliation when the existing identity cannot be found', async () => {
  const database = {
    applicationDataRetentionGroupOutcome: {
      createMany: async () => ({ count: 0 }),
      findUnique: async () => null
    }
  } as unknown as PrismaClient;

  await assert.rejects(
    recordRetentionGroupOutcome(database, retentionOutcomeInput),
    RetentionOutcomeReconciliationError
  );
});

test('retention outcome ledger surfaces read failures during duplicate reconciliation', async () => {
  const readError = new Error('Outcome read failed');
  const database = {
    applicationDataRetentionGroupOutcome: {
      createMany: async () => ({ count: 0 }),
      findUnique: async () => { throw readError; }
    }
  } as unknown as PrismaClient;

  await assert.rejects(
    recordRetentionGroupOutcome(database, retentionOutcomeInput),
    error => error === readError
  );
});
