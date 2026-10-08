"use client";

import { Suspense, useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { fetchApi } from '@/lib/api';
import { FollowUp, IncompleteConversation, Lead, LeadStats, LeadStatus } from '@/types';
import { formatWhatsAppDisplayIdentity, formatStepDisplay } from '@/lib/formatters';
import { DASHBOARD_RANGES, dashboardRangeHref, dashboardStatusHref, getBusinessDayBounds, getCustomDateBounds, getDashboardDateBounds, LEAD_PIPELINE_STATUSES, validateCustomDateRange } from '@/lib/dashboardDateRange';
import { useDashboardDateFilter } from '@/hooks/useDashboardDateFilter';

function formatDate(value: string) {
  return new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', year: 'numeric' }).format(new Date(value));
}

function getLeadInitials(name?: string, org?: string): string {
  if (name) {
    const clean = name.replace(/^(Dr\.|Mr\.|Ms\.|Mrs\.|Prof\.)\s+/i, '').trim();
    const parts = clean.split(/\s+/);
    if (parts.length >= 2) {
      return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
    }
    if (clean.length > 0) return clean.slice(0, 2).toUpperCase();
  }
  if (org) {
    const parts = org.trim().split(/\s+/);
    if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
    return org.slice(0, 2).toUpperCase();
  }
  return 'IP';
}

function DashboardContent() {
  const { range: timeRange, customDates, setRange, setCustomRange, navigationHref } = useDashboardDateFilter();
  const searchParams = useSearchParams();
  const [stats, setStats] = useState<LeadStats | null>(null);
  const [leads, setLeads] = useState<Lead[]>([]);
  const [incomplete, setIncomplete] = useState<IncompleteConversation[]>([]);
  const [followUps, setFollowUps] = useState<FollowUp[]>([]);
  const [todayFollowUps, setTodayFollowUps] = useState<FollowUp[]>([]);
  const [now, setNow] = useState(() => Date.now());
  const [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState('');
  const [customOpen, setCustomOpen] = useState(false);
  const [customFrom, setCustomFrom] = useState(customDates.dateFrom);
  const [customTo, setCustomTo] = useState(customDates.dateTo);
  const [customError, setCustomError] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const requestNow = new Date();
      const customFrom = searchParams.get('dateFrom') ?? '';
      const customTo = searchParams.get('dateTo') ?? '';
      const bounds = timeRange === 'custom'
        ? validateCustomDateRange(customFrom, customTo)
          ? getDashboardDateBounds('current_month', requestNow)
          : getCustomDateBounds(customFrom, customTo)
        : getDashboardDateBounds(timeRange, requestNow);
      const businessDay = getBusinessDayBounds(requestNow);
      const dateQueryParams = new URLSearchParams();
      if (bounds.dateFrom) dateQueryParams.set('dateFrom', bounds.dateFrom);
      if (bounds.dateTo) dateQueryParams.set('dateTo', bounds.dateTo);
      const dateQuery = dateQueryParams.toString();
      const dateParams = dateQuery ? `?${dateQuery}` : '';
      const sharedDateQuery = dateQuery ? `&${dateQuery}` : '';
      const todayParams = new URLSearchParams({ filter: 'upcoming' });
      if (businessDay.dateFrom) todayParams.set('dateFrom', businessDay.dateFrom);
      if (businessDay.dateTo) todayParams.set('dateTo', businessDay.dateTo);
      setNow(requestNow.getTime());
      const [statsData, leadsData, conversationsData, followUpsData, todayFollowUpsData] = await Promise.all([
        fetchApi(`/admin/stats${dateParams}`),
        fetchApi(`/admin/leads?page=1&limit=5${sharedDateQuery}`),
        fetchApi(`/admin/conversations${dateParams}`),
        fetchApi(`/admin/follow-ups${dateParams}`),
        fetchApi(`/admin/follow-ups?${todayParams.toString()}`)
      ]);
      setStats(statsData);
      setLeads(leadsData.leads || []);
      setIncomplete(conversationsData.conversations || []);
      setFollowUps(followUpsData.followUps || []);
      setTodayFollowUps(todayFollowUpsData.followUps || []);
      setLoaded(true);
    } catch {
      setLoaded(false);
      setError('We could not load the overview. Please try again.');
    } finally {
      setLoading(false);
    }
  }, [searchParams, timeRange]);

  useEffect(() => {
    const timer = window.setTimeout(() => { void load(); }, 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  const timeRanges = [
    { id: DASHBOARD_RANGES[0], label: 'This Month', shortLabel: 'Month' },
    { id: DASHBOARD_RANGES[1], label: 'Last 30 Days', shortLabel: '30D' },
    { id: DASHBOARD_RANGES[2], label: 'Last 7 Days', shortLabel: '7D' },
    { id: DASHBOARD_RANGES[3], label: 'All Time', shortLabel: 'All' }
  ];
  const dashboardHref = (path: string, extra?: Record<string, string>) => dashboardRangeHref(
    path,
    timeRange,
    {
      ...(timeRange === 'custom' ? {
        customDateFrom: customDates.dateFrom,
        customDateTo: customDates.dateTo
      } : {}),
      ...extra
    }
  );
  const applyCustomRange = () => {
    const validationError = setCustomRange(customFrom, customTo);
    if (validationError) {
      setCustomError(validationError);
      return;
    }
    setCustomError('');
    setCustomOpen(false);
  };

  const statusCounts = stats?.byStatus ?? {};
  const pendingFollowUps = followUps.filter(item => item.status === 'PENDING');
  const overdueFollowUps = pendingFollowUps.filter(item => new Date(item.scheduledAt).getTime() < now);
  const statusOrder: LeadStatus[] = [...LEAD_PIPELINE_STATUSES];
  const statusLabels: Record<string, string> = { NEW: 'New', CONTACTED: 'Contacted', QUALIFIED: 'Qualified', IN_PROGRESS: 'In progress', ON_HOLD: 'On hold', CONVERTED: 'Converted', NOT_INTERESTED: 'Not interested', CLOSED: 'Closed' };
  const flowLabels: Record<string, string> = {
    patent: 'Patent',
    trademark: 'Trademark',
    design: 'Design',
    copyright: 'Copyright',
    notsure: 'General IP'
  };
  const services = [
    { flowType: 'patent', label: 'Patent', icon: 'M10 2v4m0 0a4 4 0 100 8m0-8a4 4 0 110 8m0 0v4m-6-6h12' },
    { flowType: 'trademark', label: 'Trademark', icon: 'M4 4h12M10 4v12m-4 0h8' },
    { flowType: 'design', label: 'Design Registration', icon: 'M4 4h12v12H4zM7 7h6v6H7z' },
    { flowType: 'copyright', label: 'Copyright', icon: 'M15 5a6 6 0 100 10m-2-7a3 3 0 100 4' },
    { flowType: 'notsure', label: 'Not Sure', icon: 'M7 7a3 3 0 116 1c0 2-3 2-3 5m0 3v.01' }
  ];

  const statusIcons: Record<string, React.ReactNode> = {
    NEW: (
      <svg viewBox="0 0 20 20" fill="currentColor">
        <path fillRule="evenodd" d="M10 3a1 1 0 011 1v5h5a1 1 0 110 2h-5v5a1 1 0 11-2 0v-5H4a1 1 0 110-2h5V4a1 1 0 011-1z" clipRule="evenodd" />
      </svg>
    ),
    CONTACTED: (
      <svg viewBox="0 0 20 20" fill="currentColor">
        <path fillRule="evenodd" d="M18 5v8a2 2 0 01-2 2h-5l-5 4v-4H4a2 2 0 01-2-2V5a2 2 0 012-2h12a2 2 0 012 2zM7 8H5v2h2V8zm2 0h2v2H9V8zm6 0h-2v2h2V8z" clipRule="evenodd" />
      </svg>
    ),
    QUALIFIED: (
      <svg viewBox="0 0 20 20" fill="currentColor">
        <path fillRule="evenodd" d="M6.267 3.455a3.066 3.066 0 001.745-.723 3.066 3.066 0 013.976 0 3.066 3.066 0 001.745.723 3.066 3.066 0 012.812 2.812c.051.643.304 1.254.723 1.745a3.066 3.066 0 010 3.976 3.066 3.066 0 00-.723 1.745 3.066 3.066 0 01-2.812 2.812 3.066 3.066 0 00-1.745.723 3.066 3.066 0 01-3.976 0 3.066 3.066 0 00-1.745-.723 3.066 3.066 0 01-2.812-2.812 3.066 3.066 0 00-.723-1.745 3.066 3.066 0 010-3.976 3.066 3.066 0 00.723-1.745 3.066 3.066 0 012.812-2.812zm7.44 5.252a1 1 0 00-1.414-1.414L9 10.586 7.707 9.293a1 1 0 00-1.414 1.414l2 2a1 1 0 001.414 0l4-4z" clipRule="evenodd" />
      </svg>
    ),
    IN_PROGRESS: (
      <svg viewBox="0 0 20 20" fill="currentColor">
        <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm1-12a1 1 0 10-2 0v4a1 1 0 00.293.707l2.828 2.829a1 1 0 101.415-1.415L11 9.586V6z" clipRule="evenodd" />
      </svg>
    ),
    ON_HOLD: (
      <svg viewBox="0 0 20 20" fill="currentColor">
        <path fillRule="evenodd" d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zM7 8a1 1 0 012 0v4a1 1 0 11-2 0V8zm5-1a1 1 0 00-1 1v4a1 1 0 102 0V8a1 1 0 00-1-1z" clipRule="evenodd" />
      </svg>
    ),
    CONVERTED: (
      <svg viewBox="0 0 20 20" fill="currentColor">
        <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.707-9.293a1 1 0 00-1.414-1.414L9 10.586 7.707 9.293a1 1 0 00-1.414 1.414l2 2a1 1 0 001.414 0l4-4z" clipRule="evenodd" />
      </svg>
    ),
    NOT_INTERESTED: (
      <svg viewBox="0 0 20 20" fill="currentColor">
        <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zM7 9a1 1 0 000 2h6a1 1 0 100-2H7z" clipRule="evenodd" />
      </svg>
    ),
    CLOSED: (
      <svg viewBox="0 0 20 20" fill="currentColor">
        <path d="M4 3a2 2 0 100 4h12a2 2 0 100-4H4z" />
        <path fillRule="evenodd" d="M3 8h14v7a2 2 0 01-2 2H5a2 2 0 01-2-2V8zm5 3a1 1 0 011-1h2a1 1 0 110 2H9a1 1 0 01-1-1z" clipRule="evenodd" />
      </svg>
    ),
  };
  
  const cards = [
    {
      label: 'Total Leads',
      value: stats?.totalLeads ?? 0,
      note: 'All completed enquiries',
      tone: 'blue',
      href: dashboardHref('/dashboard/leads'),
      icon: (
        <svg viewBox="0 0 20 20" fill="currentColor">
          <path d="M9 6a3 3 0 11-6 0 3 3 0 016 0zM17 6a3 3 0 11-6 0 3 3 0 016 0zM12.93 17c.046-.327.07-.66.07-1a6.97 6.97 0 00-1.5-4.33A5 5 0 0119 16v1h-6.07zM6 11a5 5 0 015 5v1H1v-1a5 5 0 015-5z" />
        </svg>
      )
    },
    {
      label: 'Incomplete',
      value: incomplete.length,
      note: 'Needing attention',
      tone: 'amber',
      href: dashboardHref('/dashboard/conversations'),
      icon: (
        <svg viewBox="0 0 20 20" fill="currentColor">
          <path fillRule="evenodd" d="M18 10c0 3.866-3.582 7-8 7a8.841 8.841 0 01-4.083-.98L2 17l1.338-3.123C2.493 12.767 2 11.434 2 10c0-3.866 3.582-7 8-7s8 3.134 8 7zM7 9H5v2h2V9zm8 0h-2v2h2V9zM9 9h2v2H9V9z" clipRule="evenodd" />
        </svg>
      )
    },
    {
      label: 'Follow-ups Today',
      value: todayFollowUps.length,
      note: 'Pending reminders scheduled today',
      tone: 'indigo',
      href: dashboardHref('/dashboard/follow-ups', { filter: 'today' }),
      icon: (
        <svg viewBox="0 0 20 20" fill="currentColor">
          <path fillRule="evenodd" d="M6 2a1 1 0 00-1 1v1H4a2 2 0 00-2 2v10a2 2 0 002 2h12a2 2 0 002-2V6a2 2 0 00-2-2h-1V3a1 1 0 10-2 0v1H7V3a1 1 0 00-1-1zm0 5a1 1 0 000 2h8a1 1 0 100-2H6z" clipRule="evenodd" />
        </svg>
      )
    },
    {
      label: 'Follow-ups Due',
      value: overdueFollowUps.length,
      note: 'Overdue reminders',
      tone: 'rose',
      href: dashboardHref('/dashboard/follow-ups', { filter: 'overdue' }),
      icon: (
        <svg viewBox="0 0 20 20" fill="currentColor">
          <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm1-12a1 1 0 10-2 0v4a1 1 0 00.293.707l2.828 2.829a1 1 0 101.415-1.415L11 9.586V6z" clipRule="evenodd" />
        </svg>
      )
    },
  ];

  return (
    <div className="page-container">
      <header className="page-header">
        <div className="page-header-text">
          <p className="eyebrow">Lead management</p>
          <h1>Overview</h1>
          <p className="page-subtitle">A clear view of the enquiries that need your team today.</p>
        </div>
        <div className="header-actions">
          <div className="time-toggle-group" role="tablist" aria-label="Select timeframe">
            {timeRanges.map(range => {
              const isActive = timeRange === range.id;
              return (
                <button
                  key={range.id}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  className={`time-toggle-btn ${isActive ? 'active' : ''}`}
                  onClick={() => setRange(range.id)}
                >
                  <span className="toggle-label-full">{range.label}</span>
                  <span className="toggle-label-short">{range.shortLabel}</span>
                </button>
              );
            })}
            <div className="custom-range-wrap">
              <button
                type="button"
                role="tab"
                aria-selected={timeRange === 'custom'}
                aria-expanded={customOpen}
                className={`time-toggle-btn ${timeRange === 'custom' ? 'active' : ''}`}
                onClick={() => {
                  setCustomFrom(customDates.dateFrom);
                  setCustomTo(customDates.dateTo);
                  setCustomError('');
                  setCustomOpen(open => !open);
                }}
              >
                Custom
              </button>
              {customOpen && (
                <div className="custom-range-popover" role="dialog" aria-label="Choose custom date range">
                  <label>
                    <span>From date</span>
                    <input type="date" value={customFrom} onChange={event => setCustomFrom(event.target.value)} />
                  </label>
                  <label>
                    <span>To date</span>
                    <input type="date" value={customTo} onChange={event => setCustomTo(event.target.value)} />
                  </label>
                  {customError && <p className="custom-range-error" role="alert">{customError}</p>}
                  <div className="custom-range-actions">
                    <button type="button" className="button subtle" onClick={() => { setCustomOpen(false); setCustomError(''); }}>Cancel</button>
                    <button type="button" className="button primary" onClick={applyCustomRange}>Apply</button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      </header>

      {error && <div className="alert error-panel" role="alert"><span>{error}</span><button onClick={load} className="button subtle">Retry</button></div>}
      {loading ? (
        <div className="stats-grid">
          {[1, 2, 3, 4].map(item => <div className="skeleton stat-skeleton" key={item} />)}
        </div>
      ) : loaded ? (
        <section className="stats-grid" aria-label="Lead summary">
          {cards.map(card => (
            <Link href={card.href} className={`stat-card tone-${card.tone}`} key={card.label}>
              <div className="stat-card-header">
                <span className="stat-label">{card.label}</span>
                <span className="stat-icon-wrapper">{card.icon}</span>
              </div>
              <strong className="stat-value">{card.value}</strong>
              <div className="stat-note">{card.note}</div>
            </Link>
          ))}
        </section>
      ) : null}

      {loading ? (
        <div className="skeleton status-summary-skeleton" />
      ) : loaded ? (
        <section className="panel services-panel" aria-label="Services">
          <div className="section-heading">
            <div>
              <p className="eyebrow">Enquiry types</p>
              <h2>Services</h2>
            </div>
          </div>
          <div className="services-grid">
            {services.map(service => {
              const count = stats?.byFlowType?.[service.flowType] ?? 0;
              return (
              <Link
                href={dashboardHref('/dashboard/leads', { flowType: service.flowType })}
                className="service-card"
                key={service.flowType}
              >
                <span className="service-card-top">
                  <span className={`service-icon service-icon-${service.flowType}`} aria-hidden="true">
                    <svg viewBox="0 0 20 20" fill="none">
                      <path d={service.icon} stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  </span>
                  <span className="service-card-arrow" aria-hidden="true">→</span>
                </span>
                <span className="service-card-name">{service.label}</span>
                <strong className="service-card-count">{count}</strong>
                <span className="service-card-note">{count} {count === 1 ? 'enquiry' : 'enquiries'}</span>
              </Link>
              );
            })}
          </div>
        </section>
      ) : null}

      {loading ? (
        <div className="skeleton status-summary-skeleton" />
      ) : loaded ? (
        <section className="panel status-summary">
          <div className="section-heading">
            <div>
              <p className="eyebrow">Pipeline</p>
              <h2>Leads by status</h2>
            </div>
            <div className="pipeline-meta">
              <span className="pipeline-badge">
                <svg className="pipeline-badge-icon" viewBox="0 0 20 20" fill="currentColor">
                  <path fillRule="evenodd" d="M3 3a1 1 0 011-1h12a1 1 0 011 1v3a1 1 0 01-.293.707L12 11.414V15a1 1 0 01-.293.707l-2 2A1 1 0 018 17v-5.586L3.293 6.707A1 1 0 013 6V3z" clipRule="evenodd" />
                </svg>
                <span>{stats?.totalLeads ?? 0} leads total</span>
              </span>
            </div>
          </div>

          <div className="status-summary-grid">
            {statusOrder.map(status => {
              const count = statusCounts[status] || 0;
              const pct = stats && stats.totalLeads > 0 ? (count / stats.totalLeads) * 100 : 0;
              return (
                <Link
                  key={status}
                  href={dashboardStatusHref(
                    status,
                    timeRange,
                    customDates.dateFrom,
                    customDates.dateTo
                  )}
                  className={`status-summary-card tone-${status.toLowerCase()}`}
                  title={`View ${statusLabels[status]} leads`}
                >
                  <div className="status-card-left">
                    <span className="status-icon-box">
                      {statusIcons[status]}
                    </span>
                    <div className="status-name-wrap">
                      <span className="status-card-title">{statusLabels[status]}</span>
                      <span className="status-pct-label">{pct > 0 ? `${Math.round(pct)}% of leads` : '0 leads'}</span>
                    </div>
                  </div>
                  <div className="status-card-right">
                    <span className={`status-count-value ${count > 0 ? 'has-count' : 'zero-count'}`}>
                      {count}
                    </span>
                    <span className="status-card-arrow">→</span>
                  </div>
                </Link>
              );
            })}
          </div>
        </section>
      ) : null}

      <div className="overview-grid">
        <section className="panel attention-panel">
          <div className="section-heading">
            <div>
              <p className="eyebrow">Work queue</p>
              <h2>Needs attention</h2>
            </div>
            <Link href={navigationHref('/dashboard/conversations')} className="text-link">
              View all →
            </Link>
          </div>
          {loading ? (
            <div className="skeleton list-skeleton" />
          ) : !loaded ? (
            <div className="empty-state compact">
              <strong>Overview unavailable</strong>
              <p>Retry to load current conversations.</p>
            </div>
          ) : incomplete.length === 0 ? (
            <div className="empty-state compact">
              <span className="empty-icon">✓</span>
              <strong>No incomplete conversations</strong>
              <p>Everyone is currently caught up.</p>
            </div>
          ) : (
            <div className="feed-list">
              {incomplete.slice(0, 5).map(item => {
                const stepInfo = formatStepDisplay(item.currentQuestionId);
                return (
                  <Link
                    href={navigationHref(`/dashboard/conversations/${item.id}`)}
                    className="feed-item"
                    key={item.id}
                  >
                    <div className="feed-icon-box">
                      <svg viewBox="0 0 20 20" fill="currentColor">
                        <path fillRule="evenodd" d="M18 10c0 3.866-3.582 7-8 7a8.841 8.841 0 01-4.083-.98L2 17l1.338-3.123C2.493 12.767 2 11.434 2 10c0-3.866 3.582-7 8-7s8 3.134 8 7zM7 9H5v2h2V9zm8 0h-2v2h2V9zM9 9h2v2H9V9z" clipRule="evenodd" />
                      </svg>
                    </div>
                    <div className="feed-body">
                      <div className="feed-main-line">
                        <strong className="feed-title">
                          {formatWhatsAppDisplayIdentity(item.externalUserId)}
                        </strong>
                        {stepInfo.service && (
                          <span className="feed-tag">
                            {stepInfo.service}
                          </span>
                        )}
                      </div>
                      <div className="feed-sub-line">
                        <span className="step-label">{stepInfo.step}</span>
                        <span className="sep-bullet">·</span>
                        <span className="date-label">Updated {formatDate(item.updatedAt)}</span>
                      </div>
                    </div>
                    <div className="feed-trail">
                      <span className="status-badge status-pending">
                        Incomplete
                      </span>
                      <svg className="feed-chevron" viewBox="0 0 20 20" fill="currentColor">
                        <path fillRule="evenodd" d="M7.293 14.707a1 1 0 010-1.414L10.586 10 7.293 6.707a1 1 0 011.414-1.414l4 4a1 1 0 010 1.414l-4 4a1 1 0 01-1.414 0z" clipRule="evenodd" />
                      </svg>
                    </div>
                  </Link>
                );
              })}
            </div>
          )}
        </section>
        <section className="panel">
          <div className="section-heading">
            <div>
              <p className="eyebrow">Latest activity</p>
              <h2>Recent leads</h2>
            </div>
            <Link href={navigationHref('/dashboard/leads')} className="text-link">
              View all →
            </Link>
          </div>
          {loading ? (
            <div className="skeleton list-skeleton" />
          ) : !loaded ? (
            <div className="empty-state compact">
              <strong>Overview unavailable</strong>
              <p>Retry to load current leads.</p>
            </div>
          ) : leads.length === 0 ? (
            <div className="empty-state compact">
              <strong>No leads yet</strong>
              <p>Completed enquiries will appear here.</p>
            </div>
          ) : (
            <div className="feed-list">
              {leads.map(lead => (
                <Link href={navigationHref(`/dashboard/leads/${lead.id}`)} className="feed-item" key={lead.id}>
                  <div className="feed-avatar">
                    {getLeadInitials(lead.name, lead.organization)}
                  </div>
                  <div className="feed-body">
                    <div className="feed-main-line">
                      <strong className="feed-title">{lead.name || 'Unnamed lead'}</strong>
                      {lead.organization && (
                        <span className="feed-company">· {lead.organization}</span>
                      )}
                    </div>
                    <div className="feed-sub-line">
                      <span className="feed-tag">{flowLabels[lead.flowType] || lead.flowType}</span>
                      {lead.city && (
                        <>
                          <span className="sep-bullet">·</span>
                          <span>{lead.city}</span>
                        </>
                      )}
                      <span className="sep-bullet">·</span>
                      <span>{formatDate(lead.createdAt)}</span>
                    </div>
                  </div>
                  <div className="feed-trail">
                    <span className={`status-badge status-${lead.status.toLowerCase().replace(/_/g, '-')}`}>
                      {statusLabels[lead.status] || lead.status}
                    </span>
                    <svg className="feed-chevron" viewBox="0 0 20 20" fill="currentColor">
                      <path fillRule="evenodd" d="M7.293 14.707a1 1 0 010-1.414L10.586 10 7.293 6.707a1 1 0 011.414-1.414l4 4a1 1 0 010 1.414l-4 4a1 1 0 01-1.414 0z" clipRule="evenodd" />
                    </svg>
                  </div>
                </Link>
              ))}
            </div>
          )}
        </section>
        <section className="panel attention-panel">
          <div className="section-heading">
            <div>
              <p className="eyebrow">CRM queue</p>
              <h2>Follow-ups needing attention</h2>
            </div>
            <Link href={navigationHref('/dashboard/follow-ups')} className="text-link">
              View all →
            </Link>
          </div>
          {loading ? (
            <div className="skeleton list-skeleton" />
          ) : !loaded ? (
            <div className="empty-state compact">
              <strong>Follow-ups unavailable</strong>
              <p>Retry to load the current queue.</p>
            </div>
          ) : pendingFollowUps.length === 0 ? (
            <div className="empty-state compact">
              <span className="empty-icon">✓</span>
              <strong>No pending follow-ups</strong>
              <p>Your CRM queue is clear.</p>
            </div>
          ) : (
            <div className="attention-list">
              {pendingFollowUps
                .slice()
                .sort((a, b) => new Date(a.scheduledAt).getTime() - new Date(b.scheduledAt).getTime())
                .slice(0, 5)
                .map(item => {
                  const isOverdue = new Date(item.scheduledAt).getTime() < now;
                  return (
                    <Link href={navigationHref('/dashboard/follow-ups')} className="attention-item" key={item.id}>
                      <div className={`attention-avatar ${isOverdue ? 'is-overdue' : ''}`}>
                        <svg className="attention-avatar-icon" viewBox="0 0 20 20" fill="currentColor">
                          <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm1-12a1 1 0 10-2 0v4a1 1 0 00.293.707l2.828 2.829a1 1 0 101.415-1.415L11 9.586V6z" clipRule="evenodd" />
                        </svg>
                      </div>
                      <div className="attention-details">
                        <div className="attention-title-row">
                          <strong className="attention-phone">{item.lead.name || 'Unnamed lead'}</strong>
                          {isOverdue && <span className="overdue-tag">Overdue</span>}
                        </div>
                        <div className="attention-subtitle">
                          <span className="step-label">{item.note}</span>
                          <span className="sep-bullet">·</span>
                          <span className="date-label">{formatDate(item.scheduledAt)}</span>
                        </div>
                      </div>
                      <span className="row-arrow">→</span>
                    </Link>
                  );
                })}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

export default function Dashboard() {
  return (
    <Suspense fallback={<div className="page-container"><div className="skeleton-grid" /></div>}>
      <DashboardContent />
    </Suspense>
  );
}
