export const DASHBOARD_RANGES = [
  'current_month',
  'last_30_days',
  'last_7_days',
  'all_time'
] as const;

export type DashboardRange = typeof DASHBOARD_RANGES[number];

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

  for (const page of ['leads', 'conversations', 'follow-ups'] as const) {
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
    if (hasOverride) {
      params.set(overrideKey, '1');
      for (const bound of ['dateFrom', 'dateTo'] as const) {
        const key = bound === 'dateFrom' ? fromKey : toKey;
        if (current.has(bound)) params.set(key, current.get(bound)!);
        else params.delete(key);
      }
    } else {
      params.delete(overrideKey);
      params.delete(fromKey);
      params.delete(toKey);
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

export function getDashboardDateBounds(range: DashboardRange, now: Date): DateBounds {
  if (range === 'all_time') return {};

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
  now: Date
): DateBounds {
  if (dateFrom === null && dateTo === null) return getDashboardDateBounds(range, now);

  const parsedFrom = parseBound(dateFrom);
  const parsedTo = parseBound(dateTo);
  if (parsedFrom === null || parsedTo === null) return getDashboardDateBounds(range, now);

  const bounds = {
    ...(parsedFrom ? { dateFrom: parsedFrom } : {}),
    ...(parsedTo ? { dateTo: parsedTo } : {})
  };
  if (bounds.dateFrom && bounds.dateTo && bounds.dateFrom > bounds.dateTo) {
    return getDashboardDateBounds(range, now);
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
