import assert from 'node:assert/strict';
import test from 'node:test';
import {
  dashboardRangeHref,
  dashboardNavigationHref,
  dashboardStatusHref,
  formatBusinessDateTime,
  getFollowUpLeadId,
  getFollowUpLeadSelection,
  getCustomDateBounds,
  getBusinessDayBounds,
  getDashboardDateBounds,
  isSameBusinessDay,
  LEAD_PIPELINE_STATUSES,
  LeadPipelineStatus,
  parseDashboardRange,
  resolveDateBounds,
  sanitizeFollowUpsHistoryQuery,
  setFollowUpsDateOverride,
  serializeCustomDateRange,
  validateCustomDateRange
} from './dashboardDateRange';
import { buildLeadApiSearchParams, getLeadStatusFromSearchParams } from './leadFilters';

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
  assert.strictEqual(formatBusinessDateTime(justBeforeKolkataMidnight, now), 'Oct 7, 11:59 PM IST');
  assert.strictEqual(formatBusinessDateTime(justAfterKolkataMidnight, now), 'Today · 12:02 AM IST');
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

test('leaving Follow-ups drops its page override and return uses the shared range', () => {
  const toDashboard = dashboardNavigationHref(
    '/dashboard',
    'current_month',
    '/dashboard/follow-ups',
    'range=current_month&dateFrom=2026-09-01&dateTo=2026-10-01'
      + '&followUpsDateOverride=1&tab=today&filter=today&keep=1'
  );
  const dashboardParams = new URL(toDashboard, 'https://example.test').searchParams;
  assert.strictEqual(dashboardParams.get('range'), 'current_month');
  assert.strictEqual(dashboardParams.get('dateFrom'), null);
  assert.strictEqual(dashboardParams.get('dateTo'), null);
  assert.strictEqual(dashboardParams.get('followUpsDateFrom'), null);
  assert.strictEqual(dashboardParams.get('followUpsDateTo'), null);
  assert.strictEqual(dashboardParams.get('followUpsDateOverride'), null);
  assert.strictEqual(dashboardParams.get('tab'), 'today');
  assert.strictEqual(dashboardParams.get('filter'), 'today');
  assert.strictEqual(dashboardParams.get('keep'), '1');

  const backToFollowUps = dashboardNavigationHref(
    '/dashboard/follow-ups',
    'current_month',
    '/dashboard',
    dashboardParams.toString()
  );
  const followUpsParams = new URL(backToFollowUps, 'https://example.test').searchParams;
  assert.strictEqual(followUpsParams.get('range'), 'current_month');
  assert.strictEqual(followUpsParams.get('dateFrom'), null);
  assert.strictEqual(followUpsParams.get('dateTo'), null);
  assert.strictEqual(followUpsParams.get('followUpsDateFrom'), null);
  assert.strictEqual(followUpsParams.get('followUpsDateTo'), null);

  const customDashboard = dashboardNavigationHref(
    '/dashboard',
    'custom',
    '/dashboard/follow-ups',
    'range=custom&customDateFrom=2026-08-01&customDateTo=2026-08-10&dateFrom=2026-09-01&dateTo=2026-09-30'
  );
  const customDashboardParams = new URL(customDashboard, 'https://example.test').searchParams;
  assert.strictEqual(customDashboardParams.get('range'), 'custom');
  assert.strictEqual(customDashboardParams.get('dateFrom'), '2026-08-01');
  assert.strictEqual(customDashboardParams.get('dateTo'), '2026-08-10');
  assert.strictEqual(customDashboardParams.has('followUpsDateFrom'), false);

  const backToCustomFollowUps = dashboardNavigationHref(
    '/dashboard/follow-ups',
    'custom',
    '/dashboard',
    customDashboardParams.toString()
  );
  const customFollowUpsParams = new URL(backToCustomFollowUps, 'https://example.test').searchParams;
  assert.strictEqual(customFollowUpsParams.get('range'), 'custom');
  assert.strictEqual(customFollowUpsParams.get('customDateFrom'), '2026-08-01');
  assert.strictEqual(customFollowUpsParams.get('customDateTo'), '2026-08-10');
  assert.strictEqual(customFollowUpsParams.has('followUpsDateFrom'), false);
});

test('Follow-ups date selection writes changed bounds and its ownership marker together', () => {
  const params = new URLSearchParams('range=current_month&filter=upcoming&keep=1');
  setFollowUpsDateOverride(params, '2026-09-01T00:00:00.000Z', '2026-10-01T00:00:00.000Z');
  assert.deepStrictEqual([...params], [
    ['range', 'current_month'],
    ['filter', 'upcoming'],
    ['keep', '1'],
    ['dateFrom', '2026-09-01T00:00:00.000Z'],
    ['dateTo', '2026-10-01T00:00:00.000Z'],
    ['followUpsDateOverride', '1']
  ]);
});

test('history-return sanitization removes only marked Follow-ups date bounds', () => {
  const query = 'range=custom&customDateFrom=2026-08-01&customDateTo=2026-08-10'
    + '&dateFrom=2026-09-01&dateTo=2026-09-30&followUpsDateFrom=old-from'
    + '&followUpsDateTo=old-to&followUpsDateOverride=1&tab=today&leadId=lead-1&keep=1';
  const sanitized = sanitizeFollowUpsHistoryQuery('/dashboard/follow-ups', query, true);

  assert.ok(sanitized);
  assert.strictEqual(sanitized.get('range'), 'custom');
  assert.strictEqual(sanitized.get('customDateFrom'), '2026-08-01');
  assert.strictEqual(sanitized.get('customDateTo'), '2026-08-10');
  assert.strictEqual(sanitized.get('tab'), 'today');
  assert.strictEqual(sanitized.get('leadId'), 'lead-1');
  assert.strictEqual(sanitized.get('keep'), '1');
  for (const key of ['dateFrom', 'dateTo', 'followUpsDateFrom', 'followUpsDateTo', 'followUpsDateOverride']) {
    assert.strictEqual(sanitized.has(key), false);
  }
});

test('direct loads and refreshes preserve marked overrides; unmarked URLs are unchanged', () => {
  const marked = 'range=last_7_days&dateFrom=2026-09-01&dateTo=2026-09-07&followUpsDateOverride=1';
  assert.strictEqual(
    sanitizeFollowUpsHistoryQuery('/dashboard/follow-ups', marked, false),
    undefined
  );
  assert.strictEqual(
    sanitizeFollowUpsHistoryQuery('/dashboard/follow-ups', 'range=last_7_days&dateFrom=2026-09-01', true),
    undefined
  );
  assert.strictEqual(
    sanitizeFollowUpsHistoryQuery('/dashboard/leads', marked, true),
    undefined
  );
});

test('simulated Back and Forward sanitizes a marked Follow-ups history entry once', () => {
  const history = [
    '/dashboard/follow-ups?range=last_7_days&dateFrom=2026-09-01&dateTo=2026-09-07&followUpsDateOverride=1&keep=1',
    '/dashboard?range=last_7_days&keep=1'
  ];
  let index = 1;

  index -= 1;
  const backEntry = new URL(history[index], 'https://example.test');
  const backQuery = sanitizeFollowUpsHistoryQuery(backEntry.pathname, backEntry.search, true);
  assert.ok(backQuery);
  history[index] = `${backEntry.pathname}?${backQuery.toString()}`;

  const sanitizedEntry = new URL(history[index], 'https://example.test');
  assert.strictEqual(sanitizedEntry.searchParams.get('range'), 'last_7_days');
  assert.strictEqual(sanitizedEntry.searchParams.get('keep'), '1');
  assert.strictEqual(sanitizedEntry.searchParams.has('followUpsDateOverride'), false);
  assert.strictEqual(sanitizedEntry.searchParams.has('dateFrom'), false);

  index += 1;
  assert.strictEqual(new URL(history[index], 'https://example.test').pathname, '/dashboard');
  index -= 1;
  assert.strictEqual(
    new URL(history[index], 'https://example.test').searchParams.has('followUpsDateOverride'),
    false
  );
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

test('Dashboard pipeline status links include every status and preserve each preset range', () => {
  assert.deepStrictEqual(LEAD_PIPELINE_STATUSES, [
    'NEW',
    'CONTACTED',
    'QUALIFIED',
    'IN_PROGRESS',
    'ON_HOLD',
    'CONVERTED',
    'NOT_INTERESTED',
    'CLOSED'
  ]);

  const statuses: readonly LeadPipelineStatus[] = LEAD_PIPELINE_STATUSES;
  for (const range of ['current_month', 'last_30_days', 'last_7_days', 'all_time'] as const) {
    for (const status of statuses) {
      const url: URL = new URL(dashboardStatusHref(status, range), 'https://example.test');
      assert.strictEqual(url.pathname, '/dashboard/leads');
      assert.deepStrictEqual([...url.searchParams], [['range', range], ['status', status]]);
    }
  }
});

test('custom Dashboard pipeline status links keep custom date context separate from page overrides', () => {
  const url = new URL(
    dashboardStatusHref('QUALIFIED', 'custom', '2026-08-01', '2026-08-10'),
    'https://example.test'
  );
  assert.deepStrictEqual([...url.searchParams], [
    ['range', 'custom'],
    ['customDateFrom', '2026-08-01'],
    ['customDateTo', '2026-08-10'],
    ['status', 'QUALIFIED']
  ]);
  for (const staleFilter of ['search', 'flowType', 'city', 'source', 'page', 'dateFrom', 'dateTo']) {
    assert.strictEqual(url.searchParams.has(staleFilter), false);
  }
});

test('direct and refreshed Leads URLs initialize status and retain it in search and pagination API requests', () => {
  const directUrl = new URL(
    '/dashboard/leads?range=current_month&status=QUALIFIED',
    'https://example.test'
  );
  const initialStatus = getLeadStatusFromSearchParams(directUrl.searchParams);
  assert.strictEqual(initialStatus, 'QUALIFIED');

  const refreshedStatus = getLeadStatusFromSearchParams(new URLSearchParams(directUrl.search));
  assert.strictEqual(refreshedStatus, 'QUALIFIED');

  const searchParams = buildLeadApiSearchParams({
    page: 1,
    limit: 20,
    search: 'Acme',
    flowType: '',
    status: initialStatus,
    city: '',
    source: '',
    dateFrom: '2026-10-01T00:00:00.000Z',
    dateTo: '2026-10-08T00:00:00.000Z'
  });
  assert.strictEqual(searchParams.get('status'), 'QUALIFIED');
  assert.strictEqual(searchParams.get('search'), 'Acme');
  assert.strictEqual(searchParams.get('range'), null);
  assert.strictEqual(searchParams.get('dateFrom'), '2026-10-01T00:00:00.000Z');
  assert.strictEqual(searchParams.get('dateTo'), '2026-10-08T00:00:00.000Z');

  const paginationParams = buildLeadApiSearchParams({
    page: 2,
    limit: 20,
    search: 'Acme',
    flowType: '',
    status: initialStatus,
    city: '',
    source: '',
    dateFrom: '2026-10-01T00:00:00.000Z',
    dateTo: '2026-10-08T00:00:00.000Z'
  });
  assert.strictEqual(paginationParams.get('page'), '2');
  assert.strictEqual(paginationParams.get('status'), 'QUALIFIED');
  assert.strictEqual(paginationParams.get('search'), 'Acme');
  assert.strictEqual(paginationParams.get('dateFrom'), '2026-10-01T00:00:00.000Z');
  assert.strictEqual(paginationParams.get('dateTo'), '2026-10-08T00:00:00.000Z');
});

test('Dashboard status navigation does not inherit a Leads page-specific override', () => {
  const dashboardUrl = dashboardNavigationHref(
    '/dashboard',
    'last_7_days',
    '/dashboard/leads',
    'range=last_7_days&dateFrom=2026-09-01T00%3A00%3A00.000Z&dateTo=2026-10-01T00%3A00%3A00.000Z'
  );
  const dashboardParams = new URL(dashboardUrl, 'https://example.test').searchParams;
  assert.strictEqual(dashboardParams.get('range'), 'last_7_days');
  assert.strictEqual(dashboardParams.get('dateFrom'), null);
  assert.strictEqual(dashboardParams.get('dateTo'), null);
  assert.strictEqual(dashboardParams.get('leadsDateFrom'), '2026-09-01T00:00:00.000Z');
  assert.strictEqual(dashboardParams.get('leadsDateTo'), '2026-10-01T00:00:00.000Z');

  const statusUrl = new URL(dashboardStatusHref('CLOSED', 'last_7_days'), 'https://example.test');
  assert.deepStrictEqual([...statusUrl.searchParams], [
    ['range', 'last_7_days'],
    ['status', 'CLOSED']
  ]);
});

test('Lead-specific follow-up navigation preselects the Lead and ordinary navigation stays unscoped', () => {
  const leads = [{ id: 'lead-1' }, { id: 'lead-42' }];
  const selectedHref = dashboardNavigationHref(
    '/dashboard/follow-ups',
    'last_30_days',
    '/dashboard/leads/lead-42',
    'range=last_30_days',
    { leadId: 'lead-42' }
  );
  const selectedParams = new URL(selectedHref, 'https://example.test').searchParams;
  const requestedLeadId = getFollowUpLeadId(selectedParams);
  assert.strictEqual(requestedLeadId, 'lead-42');
  assert.strictEqual(getFollowUpLeadSelection(requestedLeadId, leads)?.id, 'lead-42');
  assert.strictEqual(selectedParams.get('range'), 'last_30_days');

  const ordinaryHref = dashboardNavigationHref(
    '/dashboard/follow-ups',
    'current_month',
    '/dashboard',
    'range=current_month'
  );
  const ordinaryParams = new URL(ordinaryHref, 'https://example.test').searchParams;
  const ordinaryLeadId = getFollowUpLeadId(ordinaryParams);
  assert.strictEqual(ordinaryLeadId, undefined);
  assert.strictEqual(getFollowUpLeadSelection(ordinaryLeadId, leads)?.id, 'lead-1');
  assert.strictEqual(ordinaryParams.get('range'), 'current_month');
  assert.strictEqual(getFollowUpLeadId(new URLSearchParams('leadId=%20')), undefined);
});
