import assert from 'node:assert/strict';
import test from 'node:test';
import { FollowUp } from '@/types';
import { getCustomDateBounds, getDashboardDateBounds } from '@/lib/dashboardDateRange';
import {
  getFollowUpsSanitizationRouteState,
  getSessionCheckResult,
  isSettingsNavigationActive,
  shouldShowAdminSettings,
  SessionCheckGeneration
} from '../DashboardShell';
import {
  applySuccessfulFollowUpMutation,
  getFollowUpGroups,
  LatestRequestGuard,
  reconcileTodayFollowUps
} from './page';

test('Follow-ups history sanitization recovers when navigation is superseded', () => {
  const pending = { pathname: '/dashboard/follow-ups', query: 'range=current_month' };

  assert.strictEqual(
    getFollowUpsSanitizationRouteState(pending, '/dashboard/follow-ups', 'range=current_month'),
    'completed'
  );
  assert.strictEqual(
    getFollowUpsSanitizationRouteState(pending, '/dashboard/leads', 'range=current_month'),
    'interrupted'
  );
  assert.strictEqual(
    getFollowUpsSanitizationRouteState(pending, '/dashboard/follow-ups', 'range=last_7_days'),
    'interrupted'
  );
  assert.strictEqual(
    getFollowUpsSanitizationRouteState(null, '/dashboard/follow-ups', 'range=current_month'),
    'idle'
  );
});

test('background session checks keep authenticated dashboard visible unless login is confirmed', () => {
  assert.deepStrictEqual(
    getSessionCheckResult('authenticated', 'authenticated', false),
    { status: 'authenticated', redirectToLogin: false }
  );
  assert.deepStrictEqual(
    getSessionCheckResult('authenticated', 'unavailable', false),
    { status: 'authenticated', redirectToLogin: false }
  );
  assert.deepStrictEqual(
    getSessionCheckResult('authenticated', 'unauthenticated', false),
    { status: 'unauthenticated', redirectToLogin: true }
  );
  assert.deepStrictEqual(
    getSessionCheckResult('unavailable', 'unavailable', true),
    { status: 'unavailable', redirectToLogin: false }
  );
});

test('session check generations discard stale responses and invalidate logout or cross-tab work', () => {
  const generations = new SessionCheckGeneration();
  const oldCheck = generations.start();
  const latestCheck = generations.start();
  assert.strictEqual(generations.isCurrent(oldCheck), false);
  assert.strictEqual(generations.isCurrent(latestCheck), true);

  generations.invalidate();
  assert.strictEqual(generations.isCurrent(latestCheck), false);
});

test('Settings navigation is limited to administrators and active on nested Settings routes', () => {
  assert.strictEqual(shouldShowAdminSettings('ADMIN'), true);
  assert.strictEqual(shouldShowAdminSettings('CLIENT'), false);
  assert.strictEqual(shouldShowAdminSettings(null), false);
  assert.strictEqual(isSettingsNavigationActive('/dashboard/settings'), true);
  assert.strictEqual(isSettingsNavigationActive('/dashboard/settings/profile'), true);
  assert.strictEqual(isSettingsNavigationActive('/dashboard/settings-old'), false);
});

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

test('all status groups sort newest timestamps first and preserve ties and invalid-date records', () => {
  const now = new Date('2026-10-11T06:30:00.000Z');
  const overdue = [
    makeFollowUp('overdue-old', 'PENDING', '2026-10-10T10:00:00.000Z'),
    makeFollowUp('overdue-tie-first', 'PENDING', '2026-10-11T04:00:00.000Z'),
    makeFollowUp('overdue-new', 'PENDING', '2026-10-11T05:00:00.000Z'),
    makeFollowUp('overdue-tie-second', 'PENDING', '2026-10-11T04:00:00.000Z')
  ];
  const today = [
    makeFollowUp('today-old', 'PENDING', '2026-10-11T07:00:00.000Z'),
    makeFollowUp('today-tie-first', 'PENDING', '2026-10-11T08:00:00.000Z'),
    makeFollowUp('today-new', 'PENDING', '2026-10-11T09:00:00.000Z'),
    makeFollowUp('today-tie-second', 'PENDING', '2026-10-11T08:00:00.000Z')
  ];
  const upcoming = [
    makeFollowUp('upcoming-old', 'PENDING', '2026-10-12T07:00:00.000Z'),
    makeFollowUp('upcoming-tie-first', 'PENDING', '2026-10-13T08:00:00.000Z'),
    makeFollowUp('upcoming-new', 'PENDING', '2026-10-14T09:00:00.000Z'),
    makeFollowUp('upcoming-tie-second', 'PENDING', '2026-10-13T08:00:00.000Z')
  ];
  const completed = [
    { ...makeFollowUp('completed-old', 'COMPLETED', '2026-10-15T00:00:00.000Z'), completedAt: '2026-10-10T04:00:00.000Z' },
    { ...makeFollowUp('completed-tie-first', 'COMPLETED', '2026-10-09T00:00:00.000Z'), completedAt: '2026-10-11T04:00:00.000Z' },
    { ...makeFollowUp('completed-new', 'COMPLETED', '2026-10-08T00:00:00.000Z'), completedAt: '2026-10-11T05:00:00.000Z' },
    { ...makeFollowUp('completed-tie-second', 'COMPLETED', '2026-10-07T00:00:00.000Z'), completedAt: '2026-10-11T04:00:00.000Z' },
    { ...makeFollowUp('completed-scheduled-fallback', 'COMPLETED', '2026-10-10T12:00:00.000Z'), completedAt: null },
    { ...makeFollowUp('completed-invalid', 'COMPLETED', 'not-a-date'), completedAt: 'not-a-date' }
  ];
  const cancelled = [
    { ...makeFollowUp('cancelled-old', 'CANCELLED', '2026-10-15T00:00:00.000Z'), updatedAt: '2026-10-08T00:00:00.000Z' },
    { ...makeFollowUp('cancelled-tie-first', 'CANCELLED', '2026-10-09T00:00:00.000Z'), updatedAt: '2026-10-10T04:00:00.000Z' },
    { ...makeFollowUp('cancelled-new', 'CANCELLED', '2026-10-07T00:00:00.000Z'), updatedAt: '2026-10-11T05:00:00.000Z' },
    { ...makeFollowUp('cancelled-tie-second', 'CANCELLED', '2026-10-06T00:00:00.000Z'), updatedAt: '2026-10-10T04:00:00.000Z' },
    { ...makeFollowUp('cancelled-invalid', 'CANCELLED', 'not-a-date'), updatedAt: 'not-a-date' }
  ];

  const groups = getFollowUpGroups([...overdue, ...upcoming, ...completed, ...cancelled], today, now);
  assert.deepStrictEqual(groups.overdue.map(item => item.id), [
    'overdue-new', 'overdue-tie-first', 'overdue-tie-second', 'overdue-old'
  ]);
  assert.deepStrictEqual(groups.today.map(item => item.id), [
    'today-new', 'today-tie-first', 'today-tie-second', 'today-old'
  ]);
  assert.deepStrictEqual(groups.upcoming.map(item => item.id), [
    'upcoming-new', 'upcoming-tie-first', 'upcoming-tie-second', 'upcoming-old'
  ]);
  assert.deepStrictEqual(groups.completed.map(item => item.id), [
    'completed-new', 'completed-tie-first', 'completed-tie-second',
    'completed-scheduled-fallback', 'completed-old', 'completed-invalid'
  ]);
  assert.deepStrictEqual(groups.cancelled.map(item => item.id), [
    'cancelled-new', 'cancelled-tie-first', 'cancelled-tie-second', 'cancelled-old', 'cancelled-invalid'
  ]);
});

test('successful completion and cancellation remove only the affected Today reminder', () => {
  const now = new Date('2026-10-11T06:30:00.000Z');
  const current = [
    makeFollowUp('completed-target', 'PENDING', '2026-10-11T12:30:00.000Z'),
    makeFollowUp('cancelled-target', 'PENDING', '2026-10-11T13:30:00.000Z'),
    makeFollowUp('unrelated', 'PENDING', '2026-10-11T14:30:00.000Z')
  ];
  const completed = reconcileTodayFollowUps(
    current,
    makeFollowUp('completed-target', 'COMPLETED', '2026-10-11T12:30:00.000Z'),
    now
  );
  const cancelled = reconcileTodayFollowUps(
    completed,
    makeFollowUp('cancelled-target', 'CANCELLED', '2026-10-11T13:30:00.000Z'),
    now
  );

  assert.deepStrictEqual(cancelled.map(item => item.id), ['unrelated']);
});

test('rescheduling reconciles Today by pending status, current instant, and IST business day', () => {
  const now = new Date('2026-10-11T06:30:00.000Z');
  const oldTodayEntry = makeFollowUp('rescheduled', 'PENDING', '2026-10-11T07:00:00.000Z');
  const unrelated = makeFollowUp('unrelated', 'PENDING', '2026-10-11T08:00:00.000Z');

  const intoToday = reconcileTodayFollowUps(
    [oldTodayEntry, unrelated],
    makeFollowUp('rescheduled', 'PENDING', '2026-10-11T12:30:00.000Z'),
    now
  );
  assert.deepStrictEqual(intoToday.map(item => item.id), ['unrelated', 'rescheduled']);

  const outOfToday = reconcileTodayFollowUps(
    intoToday,
    makeFollowUp('rescheduled', 'PENDING', '2026-10-11T18:31:00.000Z'),
    now
  );
  assert.deepStrictEqual(outOfToday.map(item => item.id), ['unrelated']);

  const past = reconcileTodayFollowUps(
    [oldTodayEntry, unrelated],
    makeFollowUp('rescheduled', 'PENDING', '2026-10-11T06:29:00.000Z'),
    now
  );
  assert.deepStrictEqual(past.map(item => item.id), ['unrelated']);

  const resolved = reconcileTodayFollowUps(
    [oldTodayEntry, unrelated],
    makeFollowUp('rescheduled', 'COMPLETED', '2026-10-11T12:30:00.000Z'),
    now
  );
  assert.deepStrictEqual(resolved.map(item => item.id), ['unrelated']);
});

test('successful reconciliation remains applied when the subsequent refresh fails', async () => {
  const now = new Date('2026-10-11T06:30:00.000Z');
  const updated = makeFollowUp('rescheduled', 'PENDING', '2026-10-11T12:30:00.000Z');
  let today = [makeFollowUp('rescheduled', 'PENDING', '2026-10-11T07:00:00.000Z')];

  await assert.rejects(applySuccessfulFollowUpMutation(
    async () => updated,
    record => { today = reconcileTodayFollowUps(today, record, now); },
    async () => { throw new Error('refresh failed'); }
  ), /refresh failed/);
  assert.deepStrictEqual(today, [updated]);
});

test('a failed mutation does not reconcile Today or start a refresh', async () => {
  let reconciled = false;
  let refreshed = false;

  await assert.rejects(applySuccessfulFollowUpMutation(
    async () => { throw new Error('mutation failed'); },
    () => { reconciled = true; },
    async () => { refreshed = true; }
  ), /mutation failed/);
  assert.strictEqual(reconciled, false);
  assert.strictEqual(refreshed, false);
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
