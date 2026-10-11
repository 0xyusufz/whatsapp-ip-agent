"use client";

import { useCallback, useEffect, useMemo } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import {
  DashboardRange,
  dashboardNavigationHref,
  dateBoundsToInputs,
  dateInputBounds,
  parseDashboardRange,
  resolveDateBounds,
  setFollowUpsDateOverride,
  serializeCustomDateRange,
  validateCustomDateRange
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
  const customDateFrom = params.get('customDateFrom');
  const customDateTo = params.get('customDateTo');

  const bounds = useMemo(() => {
    const now = new Date();
    return resolveDateBounds(range, dateFrom, dateTo, now, customDateFrom, customDateTo);
  }, [range, dateFrom, dateTo, customDateFrom, customDateTo]);
  const inputs = useMemo(() => {
    if (range === 'custom' && dateFrom === null && dateTo === null && customDateFrom && customDateTo) {
      return { dateFrom: customDateFrom, dateTo: customDateTo };
    }
    return dateBoundsToInputs(bounds);
  }, [bounds, customDateFrom, customDateTo, dateFrom, dateTo, range]);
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
    const nextBounds = {
      dateFrom: key === 'dateFrom' ? bound : next.get('dateFrom') ?? undefined,
      dateTo: key === 'dateTo' ? bound : next.get('dateTo') ?? undefined
    };
    if (pathname === '/dashboard/follow-ups' && next.get('filter') === 'today') {
      next.delete('filter');
    }
    if (!hasOverride) {
      const otherKey = key === 'dateFrom' ? 'dateTo' : 'dateFrom';
      const otherBound = otherKey === 'dateFrom' ? bounds.dateFrom : bounds.dateTo;
      if (otherBound) nextBounds[otherKey] = otherBound;
    }
    if (pathname === '/dashboard/follow-ups') {
      setFollowUpsDateOverride(next, nextBounds.dateFrom, nextBounds.dateTo);
    } else {
      if (nextBounds.dateFrom) next.set('dateFrom', nextBounds.dateFrom);
      else next.delete('dateFrom');
      if (nextBounds.dateTo) next.set('dateTo', nextBounds.dateTo);
      else next.delete('dateTo');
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
    if (pathname === '/dashboard') {
      next.delete('dateFrom');
      next.delete('dateTo');
      next.delete('customDateFrom');
      next.delete('customDateTo');
    }
    updateQuery(next);
  }, [pathname, query, updateQuery]);

  const setCustomRange = useCallback((nextDateFrom: string, nextDateTo: string) => {
    const validationError = validateCustomDateRange(nextDateFrom, nextDateTo);
    if (validationError) return validationError;
    const next = new URLSearchParams(query);
    for (const [key, value] of serializeCustomDateRange(nextDateFrom, nextDateTo)) {
      next.set(key, value);
    }
    if (pathname === '/dashboard') {
      next.delete('customDateFrom');
      next.delete('customDateTo');
    }
    updateQuery(next);
    return undefined;
  }, [pathname, query, updateQuery]);

  const navigationHref = useCallback((path: string, extra?: Record<string, string>) => (
    dashboardNavigationHref(path, range, pathname, query, extra)
  ), [pathname, query, range]);

  return {
    range,
    customDates: {
      dateFrom: pathname === '/dashboard' ? dateFrom ?? '' : customDateFrom ?? '',
      dateTo: pathname === '/dashboard' ? dateTo ?? '' : customDateTo ?? ''
    },
    bounds,
    inputs,
    hasOverride,
    setDate,
    setRange,
    setCustomRange,
    clearOverride,
    navigationHref
  };
}
