"use client";

import { useCallback, useEffect, useMemo } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import {
  DashboardRange,
  dashboardNavigationHref,
  dateBoundsToInputs,
  dateInputBounds,
  parseDashboardRange,
  resolveDateBounds
} from '@/lib/dashboardDateRange';

export function useDashboardDateFilter() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const query = searchParams.toString();
  const params = useMemo(() => new URLSearchParams(query), [query]);
  const range = parseDashboardRange(params.get('range'));
  const dateFrom = params.get('dateFrom');
  const dateTo = params.get('dateTo');

  const bounds = useMemo(() => {
    const now = new Date();
    return resolveDateBounds(range, dateFrom, dateTo, now);
  }, [range, dateFrom, dateTo]);
  const inputs = useMemo(() => dateBoundsToInputs(bounds), [bounds]);
  const hasOverride = dateFrom !== null || dateTo !== null;

  const updateQuery = useCallback((next: URLSearchParams) => {
    const queryString = next.toString();
    router.replace(queryString ? `${pathname}?${queryString}` : pathname, { scroll: false });
  }, [pathname, router]);

  useEffect(() => {
    if (params.get('range') !== range) {
      const next = new URLSearchParams(query);
      next.set('range', range);
      updateQuery(next);
    }
  }, [params, query, range, updateQuery]);

  const setDate = useCallback((key: 'dateFrom' | 'dateTo', value: string) => {
    const next = new URLSearchParams(query);
    const bound = dateInputBounds(value, key === 'dateTo');
    if (bound) next.set(key, bound);
    else next.delete(key);
    if (pathname === '/dashboard/follow-ups' && next.get('filter') === 'today') {
      next.delete('filter');
    }
    if (!hasOverride) {
      const otherKey = key === 'dateFrom' ? 'dateTo' : 'dateFrom';
      const otherBound = otherKey === 'dateFrom' ? bounds.dateFrom : bounds.dateTo;
      if (otherBound) next.set(otherKey, otherBound);
    }
    updateQuery(next);
  }, [bounds.dateFrom, bounds.dateTo, hasOverride, pathname, query, updateQuery]);

  const clearOverride = useCallback(() => {
    const next = new URLSearchParams(query);
    next.delete('dateFrom');
    next.delete('dateTo');
    const page = pathname.match(/^\/dashboard\/(leads|conversations|follow-ups)(?:\/|$)/)?.[1];
    if (page) {
      const prefix = page === 'follow-ups' ? 'followUps' : page;
      next.delete(`${prefix}DateFrom`);
      next.delete(`${prefix}DateTo`);
      next.delete(`${prefix}DateOverride`);
      if (page === 'leads') {
        for (const key of ['status', 'flowType', 'search', 'city', 'source', 'page', 'limit']) {
          next.delete(key);
        }
      }
    }
    updateQuery(next);
  }, [pathname, query, updateQuery]);

  const setRange = useCallback((nextRange: DashboardRange) => {
    const next = new URLSearchParams(query);
    next.set('range', nextRange);
    updateQuery(next);
  }, [query, updateQuery]);

  const navigationHref = useCallback((path: string, extra?: Record<string, string>) => (
    dashboardNavigationHref(path, range, pathname, query, extra)
  ), [pathname, query, range]);

  return {
    range,
    bounds,
    inputs,
    hasOverride,
    setDate,
    setRange,
    clearOverride,
    navigationHref
  };
}
