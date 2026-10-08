import assert from 'node:assert/strict';
import test from 'node:test';
import {
  dashboardRangeHref,
  dashboardNavigationHref,
  formatBusinessDateTime,
  getCustomDateBounds,
  getBusinessDayBounds,
  getDashboardDateBounds,
  isSameBusinessDay,
  parseDashboardRange,
  resolveDateBounds,
  serializeCustomDateRange,
  validateCustomDateRange
} from './dashboardDateRange';

test('parses supported ranges and falls back to current month for invalid values', () => {
  assert.strictEqual(parseDashboardRange('last_7_days'), 'last_7_days');
  assert.strictEqual(parseDashboardRange('custom'), 'custom');
  assert.strictEqual(parseDashboardRange('invalid'), 'current_month');
  assert.strictEqual(parseDashboardRange(null), 'current_month');
});

test('custom date range validates, serializes without duplicates, and uses inclusive business dates', () => {
  assert.strictEqual(validateCustomDateRange('2026-08-01', '2026-08-10'), undefined);
  assert.match(validateCustomDateRange('', '2026-08-10') ?? '', /both/);
  assert.match(validateCustomDateRange('2026-08-11', '2026-08-10') ?? '', /on or before/);
  assert.match(validateCustomDateRange('2026-02-30', '2026-03-01') ?? '', /valid dates/);
  assert.deepStrictEqual([...serializeCustomDateRange('2026-08-01', '2026-08-10')], [
    ['range', 'custom'],
    ['dateFrom', '2026-08-01'],
    ['dateTo', '2026-08-10']
  ]);
  assert.deepStrictEqual(getCustomDateBounds('2026-08-01', '2026-08-10'), {
    dateFrom: '2026-07-31T18:30:00.000Z',
    dateTo: '2026-08-10T18:30:00.000Z'
  });
  assert.deepStrictEqual(
    resolveDateBounds('custom', null, null, new Date('2026-10-08T05:00:00.000Z'), '2026-08-01', '2026-08-10'),
    getCustomDateBounds('2026-08-01', '2026-08-10')
  );
});

test('current month bounds use the Asia/Kolkata calendar month', () => {
  const now = new Date('2026-10-08T05:00:00.000Z');
  assert.deepStrictEqual(getDashboardDateBounds('current_month', now), {
    dateFrom: '2026-09-30T18:30:00.000Z',
    dateTo: '2026-10-08T05:00:00.000Z'
  });
});

test('rolling ranges use the supplied instant and all time has no bounds', () => {
  const now = new Date('2026-10-08T05:00:00.000Z');
  assert.deepStrictEqual(getDashboardDateBounds('last_30_days', now), {
    dateFrom: '2026-09-08T05:00:00.000Z',
    dateTo: '2026-10-08T05:00:00.000Z'
  });
  assert.deepStrictEqual(getDashboardDateBounds('last_7_days', now), {
    dateFrom: '2026-10-01T05:00:00.000Z',
    dateTo: '2026-10-08T05:00:00.000Z'
  });
  assert.deepStrictEqual(getDashboardDateBounds('all_time', now), {});
});

test('business day boundaries follow Asia/Kolkata midnight', () => {
  assert.deepStrictEqual(getBusinessDayBounds(new Date('2026-10-08T11:37:00.000Z')), {
    dateFrom: '2026-10-07T18:30:00.000Z',
    dateTo: '2026-10-08T18:30:00.000Z'
  });
});

test('follow-up day grouping and labels use the Asia/Kolkata calendar date', () => {
  const now = new Date('2026-10-07T18:31:00.000Z');
  const justBeforeKolkataMidnight = '2026-10-07T18:29:00.000Z';
  const justAfterKolkataMidnight = '2026-10-07T18:32:00.000Z';

  assert.strictEqual(isSameBusinessDay(justBeforeKolkataMidnight, now), false);
  assert.strictEqual(isSameBusinessDay(justAfterKolkataMidnight, now), true);
  assert.strictEqual(formatBusinessDateTime(justBeforeKolkataMidnight, now), 'Oct 7, 11:59 PM');
  assert.strictEqual(formatBusinessDateTime(justAfterKolkataMidnight, now), 'Today · 12:02 AM');
});

test('explicit page bounds override the dashboard range and clearing them restores its default', () => {
  const now = new Date('2026-10-08T05:00:00.000Z');
  assert.deepStrictEqual(
    resolveDateBounds('current_month', '2026-09-01', '2026-10-01', now),
    { dateFrom: '2026-09-01T00:00:00.000Z', dateTo: '2026-10-01T00:00:00.000Z' }
  );
  assert.deepStrictEqual(
    resolveDateBounds('last_7_days', null, null, now),
    getDashboardDateBounds('last_7_days', now)
  );
});

test('dashboard range survives CRM list, detail, and return navigation', () => {
  const listToDetail = dashboardNavigationHref(
    '/dashboard/leads/lead-1',
    'last_30_days',
    '/dashboard/leads',
    'range=last_30_days'
  );
  const detailToList = dashboardNavigationHref(
    '/dashboard/leads',
    'last_30_days',
    '/dashboard/leads/lead-1',
    new URL(listToDetail, 'https://example.test').search.slice(1)
  );
  assert.strictEqual(new URL(detailToList, 'https://example.test').searchParams.get('range'), 'last_30_days');

  const allTimeDetail = dashboardNavigationHref(
    '/dashboard/leads/lead-1',
    'all_time',
    '/dashboard',
    'range=all_time'
  );
  const allTimeList = dashboardNavigationHref(
    '/dashboard/leads',
    'all_time',
    '/dashboard/leads/lead-1',
    new URL(allTimeDetail, 'https://example.test').search.slice(1)
  );
  assert.strictEqual(new URL(allTimeList, 'https://example.test').searchParams.get('range'), 'all_time');
});

test('CRM date override survives list-detail-list without changing dashboard range', () => {
  const listToDetail = dashboardNavigationHref(
    '/dashboard/leads/lead-1',
    'current_month',
    '/dashboard/leads',
    'range=current_month&dateFrom=2026-09-01T00%3A00%3A00.000Z&dateTo=2026-10-01T00%3A00%3A00.000Z'
  );
  const detailToList = dashboardNavigationHref(
    '/dashboard/leads',
    'current_month',
    '/dashboard/leads/lead-1',
    new URL(listToDetail, 'https://example.test').search.slice(1)
  );
  const params = new URL(detailToList, 'https://example.test').searchParams;
  assert.strictEqual(params.get('range'), 'current_month');
  assert.strictEqual(params.get('dateFrom'), '2026-09-01T00:00:00.000Z');
  assert.strictEqual(params.get('dateTo'), '2026-10-01T00:00:00.000Z');
});

test('page-specific date overrides are carried without filtering unrelated CRM pages', () => {
  const toDashboard = dashboardNavigationHref(
    '/dashboard',
    'current_month',
    '/dashboard/leads',
    'range=current_month&dateFrom=2026-09-01&dateTo=2026-10-01'
  );
  const dashboardParams = new URL(toDashboard, 'https://example.test').searchParams;
  assert.strictEqual(dashboardParams.get('range'), 'current_month');
  assert.strictEqual(dashboardParams.get('dateFrom'), null);
  assert.strictEqual(dashboardParams.get('dateTo'), null);
  assert.strictEqual(dashboardParams.get('leadsDateFrom'), '2026-09-01');
  assert.strictEqual(dashboardParams.get('leadsDateTo'), '2026-10-01');

  const toConversations = dashboardNavigationHref(
    '/dashboard/conversations',
    'current_month',
    '/dashboard',
    dashboardParams.toString()
  );
  const conversationsParams = new URL(toConversations, 'https://example.test').searchParams;
  assert.strictEqual(conversationsParams.get('dateFrom'), null);
  assert.strictEqual(conversationsParams.get('dateTo'), null);
  assert.strictEqual(conversationsParams.get('leadsDateFrom'), '2026-09-01');

  const backToLeads = dashboardNavigationHref(
    '/dashboard/leads',
    'current_month',
    '/dashboard',
    conversationsParams.toString()
  );
  const leadsParams = new URL(backToLeads, 'https://example.test').searchParams;
  assert.strictEqual(leadsParams.get('dateFrom'), '2026-09-01');
  assert.strictEqual(leadsParams.get('dateTo'), '2026-10-01');
  assert.strictEqual(leadsParams.get('range'), 'current_month');
});

test('conversation override survives list-detail-list navigation', () => {
  const listToDetail = dashboardNavigationHref(
    '/dashboard/conversations/conversation-1',
    'last_7_days',
    '/dashboard/conversations',
    'range=last_7_days&dateFrom=2026-09-01&dateTo=2026-10-01'
  );
  const detailToList = dashboardNavigationHref(
    '/dashboard/conversations',
    'last_7_days',
    '/dashboard/conversations/conversation-1',
    new URL(listToDetail, 'https://example.test').search.slice(1)
  );
  const params = new URL(detailToList, 'https://example.test').searchParams;
  assert.strictEqual(params.get('range'), 'last_7_days');
  assert.strictEqual(params.get('dateFrom'), '2026-09-01');
  assert.strictEqual(params.get('dateTo'), '2026-10-01');
});

test('follow-up override remains page-scoped when navigating to another CRM page', () => {
  const toDashboard = dashboardNavigationHref(
    '/dashboard',
    'all_time',
    '/dashboard/follow-ups',
    'range=all_time&dateFrom=2026-09-01&dateTo=2026-10-01'
  );
  const dashboardParams = new URL(toDashboard, 'https://example.test').searchParams;
  assert.strictEqual(dashboardParams.get('range'), 'all_time');
  assert.strictEqual(dashboardParams.get('dateFrom'), null);
  assert.strictEqual(dashboardParams.get('followUpsDateFrom'), '2026-09-01');

  const toLeads = dashboardNavigationHref(
    '/dashboard/leads',
    'all_time',
    '/dashboard',
    dashboardParams.toString()
  );
  const leadsParams = new URL(toLeads, 'https://example.test').searchParams;
  assert.strictEqual(leadsParams.get('dateFrom'), null);
  assert.strictEqual(leadsParams.get('dateTo'), null);
  assert.strictEqual(leadsParams.get('followUpsDateFrom'), '2026-09-01');
});

test('dashboard KPI, service, and status links are fresh and carry only intended filters', () => {
  for (const range of ['current_month', 'last_30_days', 'last_7_days', 'all_time'] as const) {
    const totalLeads = new URL(dashboardRangeHref('/dashboard/leads', range), 'https://example.test');
    assert.deepStrictEqual([...totalLeads.searchParams], [['range', range]]);

    const incomplete = new URL(dashboardRangeHref('/dashboard/conversations', range), 'https://example.test');
    assert.deepStrictEqual([...incomplete.searchParams], [['range', range]]);

    const today = new URL(dashboardRangeHref('/dashboard/follow-ups', range, { filter: 'today' }), 'https://example.test');
    assert.deepStrictEqual([...today.searchParams], [['range', range], ['filter', 'today']]);

    const due = new URL(dashboardRangeHref('/dashboard/follow-ups', range, { filter: 'overdue' }), 'https://example.test');
    assert.deepStrictEqual([...due.searchParams], [['range', range], ['filter', 'overdue']]);

    const service = new URL(dashboardRangeHref('/dashboard/leads', range, { flowType: 'trademark' }), 'https://example.test');
    assert.deepStrictEqual([...service.searchParams], [['range', range], ['flowType', 'trademark']]);

    const status = new URL(dashboardRangeHref('/dashboard/leads', range, { status: 'QUALIFIED' }), 'https://example.test');
    assert.deepStrictEqual([...status.searchParams], [['range', range], ['status', 'QUALIFIED']]);
  }
});

test('custom Dashboard range links preserve dates for every CRM destination without stale filters', () => {
  for (const path of ['/dashboard/leads', '/dashboard/conversations', '/dashboard/follow-ups']) {
    const link = new URL(dashboardRangeHref(path, 'custom', {
      customDateFrom: '2026-08-01',
      customDateTo: '2026-08-10'
    }), 'https://example.test');
    assert.deepStrictEqual([...link.searchParams], [
      ['range', 'custom'],
      ['customDateFrom', '2026-08-01'],
      ['customDateTo', '2026-08-10']
    ]);
    assert.strictEqual(link.searchParams.getAll('range').length, 1);
    assert.strictEqual(link.searchParams.has('status'), false);
    assert.strictEqual(link.searchParams.has('flowType'), false);
    assert.strictEqual(link.searchParams.has('search'), false);
    assert.strictEqual(link.searchParams.has('dateFrom'), false);
    assert.strictEqual(link.searchParams.has('dateTo'), false);
  }

  const dashboardBack = dashboardNavigationHref(
    '/dashboard',
    'custom',
    '/dashboard/leads',
    'range=custom&customDateFrom=2026-08-01&customDateTo=2026-08-10&dateFrom=2026-09-01&dateTo=2026-09-30'
  );
  const dashboardParams = new URL(dashboardBack, 'https://example.test').searchParams;
  assert.strictEqual(dashboardParams.get('dateFrom'), '2026-08-01');
  assert.strictEqual(dashboardParams.get('dateTo'), '2026-08-10');
  assert.strictEqual(dashboardParams.get('customDateFrom'), null);
  assert.strictEqual(dashboardParams.get('customDateTo'), null);
});
