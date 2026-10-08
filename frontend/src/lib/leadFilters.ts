import type { DateBounds } from './dashboardDateRange';

export interface LeadApiFilters extends DateBounds {
  page: number;
  limit: number;
  search: string;
  flowType: string;
  status: string;
  city: string;
  source: string;
}

export function getLeadStatusFromSearchParams(searchParams: Pick<URLSearchParams, 'get'>): string {
  return searchParams.get('status') ?? '';
}

export function buildLeadApiSearchParams(filters: LeadApiFilters): URLSearchParams {
  const params = new URLSearchParams({
    page: String(filters.page),
    limit: String(filters.limit),
    search: filters.search,
    flowType: filters.flowType,
    status: filters.status,
    city: filters.city,
    source: filters.source
  });
  if (filters.dateFrom) params.set('dateFrom', filters.dateFrom);
  if (filters.dateTo) params.set('dateTo', filters.dateTo);
  return params;
}
