import { FOLLOW_UP_TIME_ZONE } from './followUpDateTime';

export const DASHBOARD_RANGES = [
  'current_month',
  'last_30_days',
  'last_7_days',
  'all_time',
  'custom'
] as const;

export type DashboardRange = typeof DASHBOARD_RANGES[number];

export const LEAD_PIPELINE_STATUSES = [
  'NEW',
  'CONTACTED',
  'QUALIFIED',
  'IN_PROGRESS',
  'ON_HOLD',
  'CONVERTED',
  'NOT_INTERESTED',
  'CLOSED'
] as const;

export type LeadPipelineStatus = typeof LEAD_PIPELINE_STATUSES[number];

export interface DateBounds {
  dateFrom?: string;
  dateTo?: string;
}

export function parseDashboardRange(value: string | null | undefined): DashboardRange {
  return DASHBOARD_RANGES.find(range => range === value) ?? 'current_month';
}

export function dashboardRangeHref(
  path: string,
  range: DashboardRange,
  extra?: Record<string, string>
): string {
  const params = new URLSearchParams({ range, ...extra });
  return `${path}?${params.toString()}`;
}

export function dashboardStatusHref(
  status: LeadPipelineStatus,
  range: DashboardRange,
  customDateFrom?: string,
  customDateTo?: string
): string {
  return dashboardRangeHref('/dashboard/leads', range, {
    ...(range === 'custom' && customDateFrom && customDateTo
      ? { customDateFrom, customDateTo }
      : {}),
    status
  });
}

export function setFollowUpsDateOverride(
  params: URLSearchParams,
  dateFrom: string | undefined,
  dateTo: string | undefined
): void {
  if (dateFrom) params.set('dateFrom', dateFrom);
  else params.delete('dateFrom');
  if (dateTo) params.set('dateTo', dateTo);
  else params.delete('dateTo');
  if (dateFrom || dateTo) params.set('followUpsDateOverride', '1');
  else params.delete('followUpsDateOverride');
}

export function sanitizeFollowUpsHistoryQuery(
  pathname: string,
  query: string,
  isHistoryReturn: boolean
): URLSearchParams | undefined {
  if (!isHistoryReturn || !/^\/dashboard\/follow-ups(?:\/|$)/.test(pathname)) return undefined;
  const params = new URLSearchParams(query);
  if (params.get('followUpsDateOverride') !== '1') return undefined;

  for (const key of [
    'dateFrom',
    'dateTo',
    'followUpsDateFrom',
    'followUpsDateTo',
    'followUpsDateOverride'
  ]) {
    params.delete(key);
  }
  return params;
}

type CrmPage = 'leads' | 'conversations' | 'follow-ups';

function crmPageForPath(path: string): CrmPage | undefined {
  const match = path.match(/^\/dashboard\/(leads|conversations|follow-ups)(?:\/|$)/);
  const page = match?.[1];
  if (page === 'leads' || page === 'conversations' || page === 'follow-ups') return page;
  return undefined;
}

function scopedDateKey(page: CrmPage, bound: 'dateFrom' | 'dateTo' | 'dateOverride'): string {
  const prefix = page === 'leads' ? 'leads' : page === 'conversations' ? 'conversations' : 'followUps';
  return `${prefix}${bound[0].toUpperCase()}${bound.slice(1)}`;
}

export function dashboardNavigationHref(
  targetPath: string,
  range: DashboardRange,
  currentPath: string,
  currentQuery: string,
  extra?: Record<string, string>
): string {
  const current = new URLSearchParams(currentQuery);
  const currentPage = crmPageForPath(currentPath);
  const targetPage = crmPageForPath(targetPath);
  const params = new URLSearchParams({ range, ...extra });

  if (range === 'custom' && currentPath === '/dashboard') {
    const dateFrom = current.get('dateFrom');
    const dateTo = current.get('dateTo');
    if (dateFrom !== null) params.set('customDateFrom', dateFrom);
    if (dateTo !== null) params.set('customDateTo', dateTo);
  }
  for (const key of ['customDateFrom', 'customDateTo'] as const) {
    const value = current.get(key);
    if (value !== null) params.set(key, value);
  }
  if (range === 'custom' && targetPath === '/dashboard') {
    const dateFrom = current.get('customDateFrom');
    const dateTo = current.get('customDateTo');
    if (dateFrom !== null) params.set('dateFrom', dateFrom);
    if (dateTo !== null) params.set('dateTo', dateTo);
    params.delete('customDateFrom');
    params.delete('customDateTo');
  }

  for (const page of ['leads', 'conversations', 'follow-ups'] as const) {
    if (page === 'follow-ups' && currentPage === page && targetPage !== page) continue;
    for (const bound of ['dateFrom', 'dateTo', 'dateOverride'] as const) {
      const key = scopedDateKey(page, bound);
      const value = current.get(key);
      if (value !== null) params.set(key, value);
    }
  }

  if (currentPage) {
    const hasOverride = current.has('dateFrom') || current.has('dateTo');
    const overrideKey = scopedDateKey(currentPage, 'dateOverride');
    const fromKey = scopedDateKey(currentPage, 'dateFrom');
    const toKey = scopedDateKey(currentPage, 'dateTo');
    const leavingFollowUps = currentPage === 'follow-ups' && targetPage !== currentPage;
    if (hasOverride && !leavingFollowUps) {
      params.set(overrideKey, '1');
      for (const bound of ['dateFrom', 'dateTo'] as const) {
        const key = bound === 'dateFrom' ? fromKey : toKey;
        if (current.has(bound)) params.set(key, current.get(bound)!);
        else params.delete(key);
      }
    } else if (!hasOverride || leavingFollowUps) {
      params.delete(overrideKey);
      params.delete(fromKey);
      params.delete(toKey);
    }
  }

  if (currentPage === 'follow-ups' && targetPage !== currentPage) {
    for (const [key, value] of current) {
      if ([
        'range',
        'dateFrom',
        'dateTo',
        'followUpsDateFrom',
        'followUpsDateTo',
        'followUpsDateOverride'
      ].includes(key)) continue;
      if (!params.has(key)) params.set(key, value);
    }
  }

  if (currentPage && currentPage === targetPage) {
    for (const [key, value] of current) {
      if (key !== 'range') params.set(key, value);
    }
  } else if (targetPage) {
    const overrideKey = scopedDateKey(targetPage, 'dateOverride');
    if (params.has(overrideKey)) {
      for (const bound of ['dateFrom', 'dateTo'] as const) {
        const key = scopedDateKey(targetPage, bound);
        if (params.has(key)) params.set(bound, params.get(key)!);
      }
    }
  }

  return `${targetPath}?${params.toString()}`;
}

export function getFollowUpLeadId(searchParams: URLSearchParams): string | undefined {
  const leadId = searchParams.get('leadId');
  return leadId?.trim() ? leadId : undefined;
}

export function getFollowUpLeadSelection<T extends { id: string }>(
  requestedLeadId: string | undefined,
  leads: T[]
): T | undefined {
  return (requestedLeadId && leads.find(lead => lead.id === requestedLeadId)) || leads[0];
}

export function getDashboardDateBounds(range: DashboardRange, now: Date): DateBounds {
  if (range === 'all_time') return {};
  if (range === 'custom') return {};

  let dateFrom: Date;
  if (range === 'current_month') {
    const parts = new Intl.DateTimeFormat('en', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: 'numeric'
    }).formatToParts(now);
    const year = Number(parts.find(part => part.type === 'year')?.value);
    const month = Number(parts.find(part => part.type === 'month')?.value);
    dateFrom = new Date(Date.UTC(year, month - 1, 1) - 330 * 60 * 1000);
  } else {
    const days = range === 'last_30_days' ? 30 : 7;
    dateFrom = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
  }

  return { dateFrom: dateFrom.toISOString(), dateTo: now.toISOString() };
}

export function validateCustomDateRange(dateFrom: string, dateTo: string): string | undefined {
  const validDate = (value: string) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const date = new Date(`${value}T00:00:00.000Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
  };
  if (!dateFrom || !dateTo) return 'Enter both a From date and a To date.';
  if (!validDate(dateFrom) || !validDate(dateTo)) return 'Enter valid dates.';
  if (dateFrom > dateTo) return 'From date must be on or before To date.';
  return undefined;
}

export function serializeCustomDateRange(dateFrom: string, dateTo: string): URLSearchParams {
  return new URLSearchParams({ range: 'custom', dateFrom, dateTo });
}

export function getCustomDateBounds(dateFrom: string, dateTo: string): DateBounds {
  if (validateCustomDateRange(dateFrom, dateTo)) return {};
  const businessOffset = 330 * 60 * 1000;
  const from = new Date(`${dateFrom}T00:00:00.000Z`).getTime();
  const to = new Date(`${dateTo}T00:00:00.000Z`).getTime() + 24 * 60 * 60 * 1000;
  return {
    dateFrom: new Date(from - businessOffset).toISOString(),
    dateTo: new Date(to - businessOffset).toISOString()
  };
}

export function getBusinessDayBounds(now: Date): DateBounds {
  const parts = new Intl.DateTimeFormat('en', {
    timeZone: FOLLOW_UP_TIME_ZONE,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric'
  }).formatToParts(now);
  const year = Number(parts.find(part => part.type === 'year')?.value);
  const month = Number(parts.find(part => part.type === 'month')?.value);
  const day = Number(parts.find(part => part.type === 'day')?.value);
  const offset = 330 * 60 * 1000;
  return {
    dateFrom: new Date(Date.UTC(year, month - 1, day) - offset).toISOString(),
    dateTo: new Date(Date.UTC(year, month - 1, day + 1) - offset).toISOString()
  };
}

export function getBusinessDateKey(date: Date | string): string {
  const parts = new Intl.DateTimeFormat('en', {
    timeZone: FOLLOW_UP_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(typeof date === 'string' ? new Date(date) : date);
  return ['year', 'month', 'day']
    .map(type => parts.find(part => part.type === type)?.value ?? '')
    .join('-');
}

export function isSameBusinessDay(first: Date | string, second: Date | string): boolean {
  return getBusinessDateKey(first) === getBusinessDateKey(second);
}

export function formatBusinessDateTime(date: Date | string, now: Date): string {
  const value = typeof date === 'string' ? new Date(date) : date;
  const time = new Intl.DateTimeFormat('en', {
    timeZone: FOLLOW_UP_TIME_ZONE,
    hour: 'numeric',
    minute: '2-digit'
  }).format(value);
  if (isSameBusinessDay(value, now)) return `Today · ${time} IST`;
  const formattedDate = new Intl.DateTimeFormat('en', {
    timeZone: FOLLOW_UP_TIME_ZONE,
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit'
  }).format(value);
  return `${formattedDate} IST`;
}

function parseBound(value: string | null): string | undefined | null {
  if (value === null) return undefined;
  if (!value.trim()) return null;

  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(value) && parsed.toISOString().slice(0, 10) !== value) {
    return null;
  }
  return parsed.toISOString();
}

export function resolveDateBounds(
  range: DashboardRange,
  dateFrom: string | null,
  dateTo: string | null,
  now: Date,
  customDateFrom?: string | null,
  customDateTo?: string | null
): DateBounds {
  const fallback = () => {
    if (range === 'custom') {
      if (customDateFrom && customDateTo && !validateCustomDateRange(customDateFrom, customDateTo)) {
        return getCustomDateBounds(customDateFrom, customDateTo);
      }
      return getDashboardDateBounds('current_month', now);
    }
    return getDashboardDateBounds(range, now);
  };

  if (dateFrom === null && dateTo === null) {
    return fallback();
  }

  const parsedFrom = parseBound(dateFrom);
  const parsedTo = parseBound(dateTo);
  if (parsedFrom === null || parsedTo === null) return fallback();

  const bounds = {
    ...(parsedFrom ? { dateFrom: parsedFrom } : {}),
    ...(parsedTo ? { dateTo: parsedTo } : {})
  };
  if (bounds.dateFrom && bounds.dateTo && bounds.dateFrom > bounds.dateTo) {
    return fallback();
  }
  return bounds;
}

function formatLocalDate(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function dateBoundsToInputs(bounds: DateBounds): { dateFrom: string; dateTo: string } {
  const from = bounds.dateFrom ? new Date(bounds.dateFrom) : undefined;
  const to = bounds.dateTo ? new Date(new Date(bounds.dateTo).getTime() - 1) : undefined;
  return {
    dateFrom: from && !Number.isNaN(from.getTime()) ? formatLocalDate(from) : '',
    dateTo: to && !Number.isNaN(to.getTime()) ? formatLocalDate(to) : ''
  };
}

export function dateInputBounds(value: string, isUpperBound: boolean): string | undefined {
  if (!value) return undefined;
  const date = new Date(`${value}T00:00:00`);
  if (isUpperBound) date.setDate(date.getDate() + 1);
  return date.toISOString();
}
