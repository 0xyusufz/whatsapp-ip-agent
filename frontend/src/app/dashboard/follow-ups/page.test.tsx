import assert from 'node:assert/strict';
import test from 'node:test';
import { FollowUp } from '@/types';
import { getCustomDateBounds, getDashboardDateBounds } from '@/lib/dashboardDateRange';
import { getFollowUpGroups, LatestRequestGuard } from './page';

function makeFollowUp(
  id: string,
  status: FollowUp['status'],
  scheduledAt: string
): FollowUp {
  return {
    id,
    leadId: `lead-${id}`,
    scheduledAt,
    note: id,
    status,
    completedAt: status === 'COMPLETED' ? '2026-10-11T06:00:00.000Z' : null,
    createdAt: '2026-10-01T00:00:00.000Z',
    updatedAt: '2026-10-01T00:00:00.000Z',
    lead: { id: `lead-${id}`, name: 'Test lead', organization: '' }
  };
}

test('Today count and list use pending records from the Asia/Kolkata business day', () => {
  const now = new Date('2026-10-11T06:30:00.000Z');
  const todayRecords = [
    makeFollowUp('today', 'PENDING', '2026-10-11T12:30:00.000Z'),
    makeFollowUp('previous-day', 'PENDING', '2026-10-10T18:29:00.000Z'),
    makeFollowUp('tomorrow', 'PENDING', '2026-10-11T18:31:00.000Z'),
    makeFollowUp('resolved-today', 'COMPLETED', '2026-10-11T03:00:00.000Z')
  ];

  const groups = getFollowUpGroups([], todayRecords, now);
  assert.deepStrictEqual(groups.today.map(item => item.id), ['today']);
  assert.strictEqual(groups.today.length, 1);
});

test('Upcoming follows the displayed range while resolved statuses retain in-range records', () => {
  const now = new Date('2026-10-11T06:30:00.000Z');
  const defaultBounds = getDashboardDateBounds('current_month', now);
  assert.strictEqual(defaultBounds.dateTo, now.toISOString());
  assert.strictEqual(getFollowUpGroups([], [], now).upcoming.length, 0);

  const futureRange = getCustomDateBounds('2026-10-11', '2026-10-15');
  assert.ok(new Date(futureRange.dateTo!).getTime() > now.getTime());
  const inRange = [
    makeFollowUp('future-pending', 'PENDING', '2026-10-12T06:30:00.000Z'),
    makeFollowUp('completed', 'COMPLETED', '2026-10-12T06:30:00.000Z'),
    makeFollowUp('cancelled', 'CANCELLED', '2026-10-12T06:30:00.000Z')
  ];
  const initial = getFollowUpGroups(inRange, [], now);
  assert.deepStrictEqual(initial.upcoming.map(item => item.id), ['future-pending']);

  const afterActions = inRange.map(item => item.id === 'future-pending'
    ? { ...item, status: 'COMPLETED' as const }
    : item.id === 'completed'
      ? { ...item, status: 'CANCELLED' as const }
      : item);
  const resolved = getFollowUpGroups(afterActions, [], now);
  assert.deepStrictEqual(resolved.completed.map(item => item.id), ['future-pending']);
  assert.deepStrictEqual(resolved.cancelled.map(item => item.id), ['completed', 'cancelled']);
});

test('a newer Follow-ups load prevents an older response from being applied', async () => {
  const guard = new LatestRequestGuard();
  let applied = '';
  let resolveOlder!: (value: string) => void;
  let resolveNewer!: (value: string) => void;
  const olderResponse = new Promise<string>(resolve => { resolveOlder = resolve; });
  const newerResponse = new Promise<string>(resolve => { resolveNewer = resolve; });
  const applyIfCurrent = async (generation: number, response: Promise<string>) => {
    const value = await response;
    if (guard.isCurrent(generation)) applied = value;
  };

  const olderGeneration = guard.start();
  const olderLoad = applyIfCurrent(olderGeneration, olderResponse);
  const newerGeneration = guard.start();
  const newerLoad = applyIfCurrent(newerGeneration, newerResponse);

  resolveNewer('current range');
  await newerLoad;
  resolveOlder('stale range');
  await olderLoad;
  assert.strictEqual(applied, 'current range');
});
