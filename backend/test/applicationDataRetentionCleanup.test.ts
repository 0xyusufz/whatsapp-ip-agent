import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import type { PrismaClient } from '@prisma/client';
import { cleanupApplicationDataRetention } from '../src/maintenance/applicationDataRetentionCleanup';
import { validateCleanupArgs } from '../src/scripts/cleanupApplicationDataRetention';

const generatedAt = new Date('2026-10-18T00:00:00.000Z');
const cutoff = new Date(generatedAt.getTime() - 90 * 24 * 60 * 60 * 1_000);
const oldDate = new Date(cutoff.getTime() - 1);

type Row = Record<string, unknown>;
interface FixtureOptions {
  adminSession?: Row[];
  conversation?: Row[];
  whatsappOutboundMessage?: Row[];
  failFindMany?: string;
}

function databaseFixture(options: FixtureOptions = {}): {
  database: PrismaClient;
  mutations: string[];
  pageCalls: Record<string, number>;
} {
  const rowsByModel: Record<string, Row[]> = {
    adminSession: options.adminSession ?? [],
    conversation: options.conversation ?? [],
    whatsappOutboundMessage: options.whatsappOutboundMessage ?? []
  };
  const mutations: string[] = [];
  const pageCalls: Record<string, number> = {};

  const delegate = (model: string) => ({
    findMany: async (args: {
      cursor?: Record<string, string>;
      take?: number;
      where?: { leads?: { some?: Record<string, never> } };
    }) => {
      if (options.failFindMany === model) throw new Error('Read failed');
      pageCalls[model] = (pageCalls[model] ?? 0) + 1;
      if (model === 'conversation' && args.where?.leads?.some) return [];
      const cursor = args.cursor?.id;
      const rows = [...rowsByModel[model]].sort((left, right) =>
        String(left.id).localeCompare(String(right.id))
      );
      const start = cursor
        ? rows.findIndex(row => row.id === cursor) + 1
        : 0;
      return rows.slice(start, start + (args.take ?? rows.length)).map(row => {
        if (model !== 'conversation') return row;
        const conversation = { ...row };
        const counts = conversation._count;
        if (typeof counts === 'object' && counts !== null) {
          conversation._count = {
            ...(counts as Record<string, unknown>),
            retentionOutcomes:
              (counts as Record<string, unknown>).retentionOutcomes ?? 0
          };
        }
        if (!Object.hasOwn(conversation, 'leads')) conversation.leads = [];
        return conversation;
      });
    },
    ...Object.fromEntries([
      'create',
      'update',
      'delete',
      'upsert',
      'createMany',
      'updateMany',
      'deleteMany'
    ].map(method => [method, async () => {
      mutations.push(`${model}.${method}`);
      throw new Error(`Unexpected Prisma mutation method called: ${model}.${method}`);
    }]))
  });

  const client = {
    adminSession: delegate('adminSession'),
    conversation: delegate('conversation'),
    whatsappOutboundMessage: delegate('whatsappOutboundMessage'),
    $transaction: async <T>(callback: (transaction: unknown) => Promise<T>) =>
      callback(client),
    $executeRaw: () => { throw new Error('Unexpected Prisma raw-write method called: $executeRaw'); },
    $executeRawUnsafe: () => { throw new Error('Unexpected Prisma raw-write method called: $executeRawUnsafe'); },
    $queryRaw: () => { throw new Error('Unexpected Prisma raw-query method called: $queryRaw'); },
    $queryRawUnsafe: () => { throw new Error('Unexpected Prisma raw-query method called: $queryRawUnsafe'); }
  };

  return {
    database: client as unknown as PrismaClient,
    mutations,
    pageCalls
  };
}

test('dry-run is the default and never calls Prisma deletion methods', async () => {
  const fixture = databaseFixture({
    adminSession: [
      { id: 'revoked', createdAt: oldDate, expiresAt: generatedAt, revokedAt: oldDate }
    ],
    conversation: [{
      id: 'completed-no-lead',
      updatedAt: oldDate,
      isCompleted: true,
      _count: { leads: 0 }
    }, {
      id: 'incomplete-old-no-lead',
      updatedAt: oldDate,
      isCompleted: false,
      _count: { leads: 0 }
    }, {
      id: 'completed-with-lead',
      updatedAt: oldDate,
      isCompleted: true,
      _count: { leads: 1 }
    }, {
      id: 'incomplete-recent-no-lead',
      updatedAt: generatedAt,
      isCompleted: false,
      _count: { leads: 0 }
    }, {
      id: 'incomplete-exact-cutoff-no-lead',
      updatedAt: cutoff,
      isCompleted: false,
      _count: { leads: 0 }
    }],
    whatsappOutboundMessage: [
      { id: 'sent', updatedAt: oldDate, status: 'sent', lastError: null }
    ]
  });

  const result = await cleanupApplicationDataRetention({
    database: fixture.database,
    generatedAt
  });

  assert.strictEqual(result.mode, 'dry-run');
  assert.deepStrictEqual(fixture.mutations, []);
  assert.strictEqual(result.models.adminSessions.candidateCount, 1);
  assert.strictEqual(result.models.adminSessions.deletedCount, 0);
  assert.strictEqual(result.models.conversations.reportCandidateCount, 2);
  assert.strictEqual(result.models.conversations.dependencyInventoryIncompleteCount, 1);
  assert.strictEqual(result.models.conversations.deletedCount, 0);
  assert.match(result.models.conversations.reason, /disabled/);
  assert.strictEqual(result.models.whatsappOutboundMessages.candidateCount, 1);
});

test('dry-run includes only old no-Lead Conversations with a complete dependency inventory', async () => {
  const fixture = databaseFixture({
    conversation: [
      { id: 'completed-old-no-lead', updatedAt: oldDate, isCompleted: true, _count: { leads: 0, retentionOutcomes: 2 } },
      { id: 'incomplete-old-no-lead', updatedAt: oldDate, isCompleted: false, _count: { leads: 0, retentionOutcomes: 0 } },
      { id: 'incomplete-old-with-lead', updatedAt: oldDate, isCompleted: false, _count: { leads: 1, retentionOutcomes: 10 } },
      { id: 'incomplete-recent-no-lead', updatedAt: generatedAt, isCompleted: false, _count: { leads: 0, retentionOutcomes: 5 } },
      { id: 'incomplete-exact-cutoff-no-lead', updatedAt: cutoff, isCompleted: false, _count: { leads: 0, retentionOutcomes: 7 } }
    ]
  });

  const result = await cleanupApplicationDataRetention({
    database: fixture.database,
    generatedAt
  });

  assert.strictEqual(result.models.conversations.reportCandidateCount, 1);
  assert.strictEqual(result.models.conversations.dependencyInventoryIncompleteCount, 1);
  assert.deepStrictEqual(result.models.conversations.retentionOutcomeDependencyWarning, {
    referenceCount: 2,
    deletionApproved: false,
    message: 'Dependency references require review; this warning is not approval for deletion.'
  });
  assert.strictEqual(result.models.conversations.deletedCount, 0);
  assert.deepStrictEqual(fixture.mutations, []);
});

test('CLI accepts no options and rejects all arguments, including --apply', () => {
  assert.doesNotThrow(() => validateCleanupArgs([]));
  assert.throws(() => validateCleanupArgs(['--apply']), /Usage/);
  assert.throws(() => validateCleanupArgs(['--dry-run']), /Usage/);
  assert.throws(() => validateCleanupArgs(['--apply', '--force']), /Usage/);
});

test('the supported CLI rejects --apply before loading Prisma or running cleanup', () => {
  const scriptPath = path.resolve(__dirname, '../src/scripts/cleanupApplicationDataRetention.ts');
  const result = spawnSync(process.execPath, ['--import', 'tsx', scriptPath, '--apply'], {
    cwd: path.resolve(__dirname, '..'),
    encoding: 'utf8',
    env: {
      ...process.env,
      DATABASE_URL: ''
    }
  });

  assert.strictEqual(result.status, 1);
  assert.match(result.stderr, /Usage: cleanupApplicationDataRetention\.js/);
  assert.doesNotMatch(result.stdout, /candidateCount|deletedCount/);
  assert.doesNotMatch(result.stderr, /Prisma|cleanup failed/);
});

test('uses a strict UTC cutoff boundary for session candidates', async () => {
  const fixture = databaseFixture({
    adminSession: [
      { id: 'before-cutoff', createdAt: oldDate, expiresAt: generatedAt, revokedAt: null },
      { id: 'at-cutoff', createdAt: cutoff, expiresAt: generatedAt, revokedAt: null }
    ]
  });

  const result = await cleanupApplicationDataRetention({
    database: fixture.database,
    generatedAt
  });

  assert.strictEqual(result.cutoff, cutoff.toISOString());
  assert.strictEqual(result.models.adminSessions.candidateCount, 1);
});

test('reports candidates for review without deleting any records', async () => {
  const fixture = databaseFixture({
    adminSession: [
      { id: 'revoked-old', createdAt: oldDate, expiresAt: generatedAt, revokedAt: oldDate },
      { id: 'expired-old', createdAt: oldDate, expiresAt: oldDate, revokedAt: null },
      { id: 'active-old', createdAt: oldDate, expiresAt: new Date('2027-01-01T00:00:00.000Z'), revokedAt: null },
      { id: 'recent-revoked', createdAt: generatedAt, expiresAt: generatedAt, revokedAt: generatedAt }
    ],
    conversation: [{
      id: 'completed-no-lead',
      updatedAt: oldDate,
      isCompleted: true,
      _count: { leads: 0 }
    }],
    whatsappOutboundMessage: [
      { id: 'sent-old', updatedAt: oldDate, status: 'sent', lastError: null },
      { id: 'failed-old', updatedAt: oldDate, status: 'failed', lastError: 'provider rejected' },
      { id: 'ambiguous-old', updatedAt: oldDate, status: 'failed', lastError: 'DELIVERY OUTCOME UNKNOWN; reconcile' },
      { id: 'pending-old', updatedAt: oldDate, status: 'pending', lastError: null },
      { id: 'retryable-old', updatedAt: oldDate, status: 'retryable', lastError: null },
      { id: 'sending-old', updatedAt: oldDate, status: 'sending', lastError: null }
    ]
  });

  const result = await cleanupApplicationDataRetention({ database: fixture.database, generatedAt });

  assert.strictEqual(result.mode, 'dry-run');
  assert.strictEqual(result.models.adminSessions.candidateCount, 2);
  assert.strictEqual(result.models.adminSessions.deletedCount, 0);
  assert.strictEqual(result.models.whatsappOutboundMessages.candidateCount, 2);
  assert.strictEqual(result.models.whatsappOutboundMessages.deletedCount, 0);
  assert.deepStrictEqual(fixture.mutations, []);
});

test('paginates candidate discovery across the shared page-size boundary', async () => {
  const sessions = Array.from({ length: 2_001 }, (_, index) => ({
    id: `session-${String(index).padStart(4, '0')}`,
    createdAt: oldDate,
    expiresAt: oldDate,
    revokedAt: null
  }));
  const fixture = databaseFixture({ adminSession: sessions });

  const result = await cleanupApplicationDataRetention({
    database: fixture.database,
    generatedAt
  });

  assert.strictEqual(result.models.adminSessions.candidateCount, 2_001);
  assert.strictEqual(fixture.pageCalls.adminSession, 2);
});

test('surfaces read failures without a success-shaped result', async () => {
  const readFailure = databaseFixture({ failFindMany: 'adminSession' });
  await assert.rejects(
    cleanupApplicationDataRetention({ database: readFailure.database, generatedAt }),
    /Read failed/
  );
});
