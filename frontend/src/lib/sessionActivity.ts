import { fetchApi } from './api';

export type LoginActivityStatus =
  | 'active'
  | 'logged_out'
  | 'expired'
  | 'replaced'
  | 'disabled'
  | 'password_reset'
  | 'revoked_unknown';

export interface LoginActivityItem {
  id: string;
  username: string;
  loginAt: string;
  lastActivityAt: null;
  endAt: string | null;
  durationMs: number;
  status: LoginActivityStatus;
  browser: string | null;
  browserVersion: string | null;
  operatingSystem: string | null;
  deviceType: string;
  clientIp: string | null;
}

export interface LoginActivityFilters {
  username?: string;
  dateFrom?: string;
  dateTo?: string;
  status?: LoginActivityStatus | '';
  page?: number;
  limit?: number;
}

export interface LoginActivityPage {
  items: LoginActivityItem[];
  page: number;
  limit: number;
  total: number;
}

export interface AccountSessionActivityEvent {
  id: string;
  event: 'LOGIN' | 'LOGOUT' | 'EXPIRED' | 'REPLACED' | 'ACCOUNT_DISABLED' | 'PASSWORD_RESET';
  occurredAt: string;
}

export interface AccountSessionActivity {
  id: string;
  status: LoginActivityStatus;
  loginAt: string;
  endAt: string | null;
  endAtType: 'recorded' | 'expiry_deadline' | null;
  endReason: 'LOGOUT' | 'EXPIRED' | 'REPLACED' | 'ACCOUNT_DISABLED' | 'PASSWORD_RESET' | null;
  browser: string | null;
  browserVersion: string | null;
  operatingSystem: string | null;
  deviceType: string;
  clientIp: string | null;
  events: AccountSessionActivityEvent[];
}

export interface AccountLoginActivityPage {
  account: {
    id: string;
    username: string;
    role: 'ADMIN' | 'CLIENT';
    enabled: boolean;
  };
  items: AccountSessionActivity[];
  page: number;
  limit: number;
  total: number;
}

export function getSessionEndTimeLabel(endAtType: AccountSessionActivity['endAtType']): string {
  if (endAtType === 'recorded') return 'Recorded end time';
  if (endAtType === 'expiry_deadline') return 'Scheduled expiry deadline';
  return 'End time';
}

const STATUSES: LoginActivityStatus[] = [
  'active',
  'logged_out',
  'expired',
  'replaced',
  'disabled',
  'password_reset',
  'revoked_unknown'
];

export function buildLoginActivityQuery(filters: LoginActivityFilters): string {
  const query = new URLSearchParams();
  if (filters.username?.trim()) query.set('username', filters.username.trim());
  if (filters.dateFrom) query.set('dateFrom', filters.dateFrom);
  if (filters.dateTo) query.set('dateTo', filters.dateTo);
  if (filters.status) query.set('status', filters.status);
  if (filters.page) query.set('page', String(filters.page));
  if (filters.limit) query.set('limit', String(filters.limit));
  return query.toString();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function optionalString(value: unknown): value is string | null {
  return value === null || typeof value === 'string';
}

function parseActivityItem(value: unknown): LoginActivityItem {
  if (
    !isRecord(value) ||
    typeof value.id !== 'string' ||
    typeof value.username !== 'string' ||
    typeof value.loginAt !== 'string' ||
    value.lastActivityAt !== null ||
    !optionalString(value.endAt) ||
    typeof value.durationMs !== 'number' ||
    !Number.isFinite(value.durationMs) ||
    value.durationMs < 0 ||
    typeof value.status !== 'string' ||
    !STATUSES.includes(value.status as LoginActivityStatus) ||
    !optionalString(value.browser) ||
    !optionalString(value.browserVersion) ||
    !optionalString(value.operatingSystem) ||
    typeof value.deviceType !== 'string' ||
    !optionalString(value.clientIp)
  ) {
    throw new Error('Invalid login activity response');
  }
  return {
    id: value.id,
    username: value.username,
    loginAt: value.loginAt,
    lastActivityAt: null,
    endAt: value.endAt,
    durationMs: value.durationMs,
    status: value.status as LoginActivityStatus,
    browser: value.browser,
    browserVersion: value.browserVersion,
    operatingSystem: value.operatingSystem,
    deviceType: value.deviceType,
    clientIp: value.clientIp
  };
}

export async function listLoginActivity(filters: LoginActivityFilters = {}): Promise<LoginActivityPage> {
  const query = buildLoginActivityQuery(filters);
  const result: unknown = await fetchApi(`/admin/login-activity${query ? `?${query}` : ''}`, {
    cache: 'no-store'
  });
  if (
    !isRecord(result) ||
    !Array.isArray(result.items) ||
    typeof result.page !== 'number' ||
    typeof result.limit !== 'number' ||
    typeof result.total !== 'number' ||
    !Number.isSafeInteger(result.page) ||
    !Number.isSafeInteger(result.limit) ||
    !Number.isSafeInteger(result.total) ||
    result.page < 1 ||
    result.limit < 1 ||
    result.total < 0
  ) {
    throw new Error('Invalid login activity response');
  }
  return {
    items: result.items.map(parseActivityItem),
    page: result.page,
    limit: result.limit,
    total: result.total
  };
}

export async function listAccountLoginActivity(
  accountId: string,
  filters: Omit<LoginActivityFilters, 'username'> = {}
): Promise<AccountLoginActivityPage> {
  const query = buildLoginActivityQuery(filters);
  const result: unknown = await fetchApi(
    `/admin/accounts/${encodeURIComponent(accountId)}/login-activity${query ? `?${query}` : ''}`,
    { cache: 'no-store' }
  );
  if (
    !isRecord(result) ||
    !isRecord(result.account) ||
    typeof result.account.id !== 'string' ||
    typeof result.account.username !== 'string' ||
    (result.account.role !== 'ADMIN' && result.account.role !== 'CLIENT') ||
    typeof result.account.enabled !== 'boolean' ||
    !Array.isArray(result.items) ||
    typeof result.page !== 'number' ||
    typeof result.limit !== 'number' ||
    typeof result.total !== 'number' ||
    !Number.isSafeInteger(result.page) ||
    !Number.isSafeInteger(result.limit) ||
    !Number.isSafeInteger(result.total) ||
    result.page < 1 ||
    result.limit < 1 ||
    result.total < 0
  ) {
    throw new Error('Invalid account login activity response');
  }

  const endReasons = ['LOGOUT', 'EXPIRED', 'REPLACED', 'ACCOUNT_DISABLED', 'PASSWORD_RESET'];
  const events = ['LOGIN', 'LOGOUT', 'EXPIRED', 'REPLACED', 'ACCOUNT_DISABLED', 'PASSWORD_RESET'];
  const items = result.items.map((value): AccountSessionActivity => {
    if (
      !isRecord(value) ||
      typeof value.id !== 'string' ||
      typeof value.status !== 'string' ||
      !STATUSES.includes(value.status as LoginActivityStatus) ||
      typeof value.loginAt !== 'string' ||
      !optionalString(value.endAt) ||
      !(value.endAtType === null || value.endAtType === 'recorded' || value.endAtType === 'expiry_deadline') ||
      !(value.endReason === null || (typeof value.endReason === 'string' && endReasons.includes(value.endReason))) ||
      !optionalString(value.browser) ||
      !optionalString(value.browserVersion) ||
      !optionalString(value.operatingSystem) ||
      typeof value.deviceType !== 'string' ||
      !optionalString(value.clientIp) ||
      !Array.isArray(value.events)
    ) {
      throw new Error('Invalid account login activity response');
    }
    const sessionEvents = value.events.map((event): AccountSessionActivityEvent => {
      if (
        !isRecord(event) ||
        typeof event.id !== 'string' ||
        typeof event.event !== 'string' ||
        !events.includes(event.event) ||
        typeof event.occurredAt !== 'string'
      ) {
        throw new Error('Invalid account login activity event');
      }
      return {
        id: event.id,
        event: event.event as AccountSessionActivityEvent['event'],
        occurredAt: event.occurredAt
      };
    });
    return {
      id: value.id,
      status: value.status as LoginActivityStatus,
      loginAt: value.loginAt,
      endAt: value.endAt,
      endAtType: value.endAtType,
      endReason: value.endReason as AccountSessionActivity['endReason'],
      browser: value.browser,
      browserVersion: value.browserVersion,
      operatingSystem: value.operatingSystem,
      deviceType: value.deviceType,
      clientIp: value.clientIp,
      events: sessionEvents
    };
  });

  return {
    account: {
      id: result.account.id,
      username: result.account.username,
      role: result.account.role,
      enabled: result.account.enabled
    },
    items,
    page: result.page,
    limit: result.limit,
    total: result.total
  };
}
