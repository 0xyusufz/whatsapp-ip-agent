"use client";

import Link from 'next/link';
import { FormEvent, useEffect, useRef, useState } from 'react';
import { ApiError } from '@/lib/api';
import {
  AccountLoginActivityPage,
  AccountSessionActivity,
  getSessionEndTimeLabel,
  listAccountLoginActivity,
  LoginActivityFilters,
  LoginActivityStatus
} from '@/lib/sessionActivity';

const PAGE_SIZE = 25;

const STATUS_LABELS: Record<LoginActivityStatus, string> = {
  active: 'Active',
  logged_out: 'Logged out',
  expired: 'Expired',
  replaced: 'Replaced',
  disabled: 'Account disabled',
  password_reset: 'Password reset',
  revoked_unknown: 'Revoked · reason unavailable'
};

const EVENT_LABELS: Record<AccountSessionActivity['events'][number]['event'], string> = {
  LOGIN: 'Login',
  LOGOUT: 'Logout',
  EXPIRED: 'Session expired',
  REPLACED: 'Session replaced',
  ACCOUNT_DISABLED: 'Account disabled',
  PASSWORD_RESET: 'Password reset'
};

const END_REASON_LABELS: Record<NonNullable<AccountSessionActivity['endReason']>, string> = {
  LOGOUT: STATUS_LABELS.logged_out,
  EXPIRED: STATUS_LABELS.expired,
  REPLACED: STATUS_LABELS.replaced,
  ACCOUNT_DISABLED: STATUS_LABELS.disabled,
  PASSWORD_RESET: STATUS_LABELS.password_reset
};

function formatDate(value: string | null): string {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? 'Unknown' : date.toLocaleString();
}

function SessionCard({ session, index }: { session: AccountSessionActivity; index: number }) {
  const browser = session.browser
    ? `${session.browser}${session.browserVersion ? ` ${session.browserVersion}` : ''}`
    : 'Unavailable';

  return (
    <article className="account-session-card">
      <div className="account-session-heading">
        <div>
          <span className={`login-activity-status status-${session.status}`}>{STATUS_LABELS[session.status]}</span>
          <h3>Session {index + 1}</h3>
        </div>
      </div>
      <dl className="login-activity-details account-session-details">
        <div><dt>Login time</dt><dd>{formatDate(session.loginAt)}</dd></div>
        <div><dt aria-label={getSessionEndTimeLabel(session.endAtType)}>{getSessionEndTimeLabel(session.endAtType)}</dt><dd>{formatDate(session.endAt)}</dd></div>
        <div><dt>End reason</dt><dd>{session.endReason ? END_REASON_LABELS[session.endReason] : 'Not recorded'}</dd></div>
        <div><dt>Browser</dt><dd>{browser}</dd></div>
        <div><dt>Operating system</dt><dd>{session.operatingSystem ?? 'Unavailable'}</dd></div>
        <div><dt>Device type</dt><dd>{session.deviceType === 'unknown' ? 'Unavailable' : session.deviceType}</dd></div>
        <div><dt>IP address</dt><dd>{session.clientIp ?? 'Unavailable'}</dd></div>
      </dl>
      <div className="account-session-events">
        <h4>Recorded events</h4>
        {session.events.length ? (
          <ol className="activity-event-list">
            {session.events.map(event => (
              <li key={event.id}>
                <span className="activity-event-marker" aria-hidden="true" />
                <span><strong>{EVENT_LABELS[event.event]}</strong><time dateTime={event.occurredAt}>{formatDate(event.occurredAt)}</time></span>
              </li>
            ))}
          </ol>
        ) : (
          <p className="account-management-note">No activity events were recorded for this session.</p>
        )}
      </div>
    </article>
  );
}

export default function AccountLoginActivity({ accountId }: { accountId: string }) {
  const [filters, setFilters] = useState<Omit<LoginActivityFilters, 'username'>>({});
  const [appliedFilters, setAppliedFilters] = useState<Omit<LoginActivityFilters, 'username'>>({});
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<AccountLoginActivityPage | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notFound, setNotFound] = useState(false);
  const requestId = useRef(0);

  useEffect(() => {
    let active = true;
    const currentRequestId = ++requestId.current;
    void listAccountLoginActivity(accountId, { ...appliedFilters, page, limit: PAGE_SIZE }).then(response => {
      if (!active || requestId.current !== currentRequestId) return;
      setResult(response);
      setNotFound(false);
    }).catch(loadError => {
      if (!active || requestId.current !== currentRequestId) return;
      if (loadError instanceof ApiError && loadError.status === 404) {
        setNotFound(true);
      } else {
        setResult(null);
        setError('Session history could not be loaded. Check your connection and try again.');
      }
    }).finally(() => {
      if (active && requestId.current === currentRequestId) setLoading(false);
    });
    return () => { active = false; };
  }, [accountId, appliedFilters, page]);

  const applyFilters = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setPage(1);
    setResult(null);
    setError('');
    setLoading(true);
    setAppliedFilters({
      dateFrom: filters.dateFrom || undefined,
      dateTo: filters.dateTo || undefined,
      status: filters.status || undefined
    });
  };

  const changePage = (nextPage: number) => {
    setPage(nextPage);
    setResult(null);
    setError('');
    setLoading(true);
  };

  const totalPages = result ? Math.max(1, Math.ceil(result.total / PAGE_SIZE)) : 1;
  return (
    <section className="panel login-activity-panel account-history" aria-labelledby="account-history-title">
      <Link className="account-history-back" href="/dashboard/settings/login-activity">← Back to accounts</Link>
      <div className="login-activity-heading account-history-heading">
        <div>
          <p className="eyebrow">Login Activity</p>
          <h2 id="account-history-title">{result?.account.username ?? 'Account history'}</h2>
          {result && <p className="page-subtitle">{result.account.role === 'ADMIN' ? 'Administrator' : 'Client'} · {result.account.enabled ? 'Enabled' : 'Disabled'}</p>}
        </div>
        {result && <span className="record-count">{result.total} sessions</span>}
      </div>

      <form className="login-activity-filters account-history-filters" onSubmit={applyFilters}>
        <label><span>From</span><input type="date" value={filters.dateFrom ?? ''} onChange={event => setFilters(current => ({ ...current, dateFrom: event.target.value }))} /></label>
        <label><span>To</span><input type="date" value={filters.dateTo ?? ''} onChange={event => setFilters(current => ({ ...current, dateTo: event.target.value }))} /></label>
        <label>
          <span>Status</span>
          <select value={filters.status ?? ''} onChange={event => setFilters(current => ({ ...current, status: event.target.value as LoginActivityStatus | '' }))}>
            <option value="">All statuses</option>
            {Object.entries(STATUS_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        <button className="button primary account-action-button" type="submit">Apply filters</button>
      </form>

      {error && <div className="alert error-panel" role="alert">{error}</div>}
      {notFound ? (
        <p className="account-management-note" role="status">This account could not be found.</p>
      ) : loading ? (
        <p className="account-management-note" role="status">Loading session history…</p>
      ) : result?.items.length ? (
        <>
          <div className="account-session-list" aria-busy={loading}>
            {result.items.map((session, index) => <SessionCard key={session.id} session={session} index={(page - 1) * PAGE_SIZE + index} />)}
          </div>
          <div className="login-activity-pagination">
            <span>Page {page} of {totalPages}</span>
            <div>
              <button className="button subtle account-action-button" disabled={page <= 1 || loading} onClick={() => changePage(page - 1)} type="button">Previous</button>
              <button className="button subtle account-action-button" disabled={page >= totalPages || loading} onClick={() => changePage(page + 1)} type="button">Next</button>
            </div>
          </div>
        </>
      ) : (
        <p className="account-management-note" role="status">
          {error ? 'Session history is unavailable.' : 'No session history matches these filters.'}
        </p>
      )}
    </section>
  );
}
