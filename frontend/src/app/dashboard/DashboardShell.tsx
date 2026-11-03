"use client";

import { Suspense, useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import {
  fetchAuthenticatedSession,
  fetchApi,
  type AuthenticatedAccount
} from '@/lib/api';
import type { AdminSessionStatus } from '@/lib/sessionStatus';
import Link from 'next/link';
import { useDashboardDateFilter } from '@/hooks/useDashboardDateFilter';
import { sanitizeFollowUpsHistoryQuery } from '@/lib/dashboardDateRange';

const SIDEBAR_COLLAPSED_STORAGE_KEY = 'dashboard-sidebar-collapsed';
const SIDEBAR_PREFERENCE_EVENT = 'dashboard-sidebar-preference-change';
let sidebarPreferenceFallback: boolean | undefined;

export function getSessionCheckResult(
  currentStatus: AdminSessionStatus,
  result: AdminSessionStatus,
  showPendingScreen: boolean
): { status: AdminSessionStatus; redirectToLogin: boolean } {
  return {
    status: result === 'unavailable' && !showPendingScreen ? currentStatus : result,
    redirectToLogin: result === 'unauthenticated'
  };
}

export class SessionCheckGeneration {
  private generation = 0;

  start() {
    this.generation += 1;
    return this.generation;
  }

  isCurrent(generation: number) {
    return generation === this.generation;
  }

  invalidate() {
    this.generation += 1;
  }
}

function readSidebarPreference(): boolean {
  try {
    return window.localStorage.getItem(SIDEBAR_COLLAPSED_STORAGE_KEY) === 'true';
  } catch {
    return sidebarPreferenceFallback ?? false;
  }
}

function subscribeToSidebarPreference(onChange: () => void): () => void {
  window.addEventListener('storage', onChange);
  window.addEventListener(SIDEBAR_PREFERENCE_EVENT, onChange);
  return () => {
    window.removeEventListener('storage', onChange);
    window.removeEventListener(SIDEBAR_PREFERENCE_EVENT, onChange);
  };
}

function saveSidebarPreference(collapsed: boolean): void {
  sidebarPreferenceFallback = collapsed;
  try {
    window.localStorage.setItem(SIDEBAR_COLLAPSED_STORAGE_KEY, String(collapsed));
  } catch {
    // Keep the preference for this session when browser storage is unavailable.
  }
  window.dispatchEvent(new Event(SIDEBAR_PREFERENCE_EVENT));
}

export function getFollowUpsSanitizationRouteState(
  pending: { pathname: string; query: string } | null,
  pathname: string,
  query: string
): 'idle' | 'completed' | 'interrupted' {
  if (!pending) return 'idle';
  return pathname === pending.pathname && query === pending.query ? 'completed' : 'interrupted';
}

export function shouldShowAdminSettings(role: AuthenticatedAccount['role'] | null): boolean {
  return role === 'ADMIN';
}

export function getSettingsRouteAccess(
  pathname: string,
  role: AuthenticatedAccount['role'] | null
): 'not-settings' | 'checking' | 'allowed' | 'redirect' {
  const normalizedPathname = pathname.replace(/\/+$/, '') || '/';
  if (
    normalizedPathname !== '/dashboard/settings' &&
    !normalizedPathname.startsWith('/dashboard/settings/')
  ) {
    return 'not-settings';
  }
  if (role === null) return 'checking';
  return role === 'ADMIN' ? 'allowed' : 'redirect';
}

export function isSettingsNavigationActive(pathname: string): boolean {
  return pathname === '/dashboard/settings' || pathname.startsWith('/dashboard/settings/');
}

function DashboardLayoutContent({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { navigationHref } = useDashboardDateFilter();
  const [sessionStatus, setSessionStatus] = useState<AdminSessionStatus>('authenticated');
  const sessionStatusRef = useRef<AdminSessionStatus>(sessionStatus);
  const [authenticatedAccount, setAuthenticatedAccount] = useState<AuthenticatedAccount | null>(null);
  const settingsRouteAccess = getSettingsRouteAccess(pathname, authenticatedAccount?.role ?? null);
  const [sessionMessage, setSessionMessage] = useState('');
  const [logoutError, setLogoutError] = useState('');
  const sidebarCollapsed = useSyncExternalStore(
    subscribeToSidebarPreference,
    readSidebarPreference,
    () => false
  );
  const sessionCheckGeneration = useRef(new SessionCheckGeneration());
  const mounted = useRef(false);
  const hideDocumentUntilSessionVerified = useRef(false);
  const pendingFollowUpsSanitization = useRef<{ pathname: string; query: string } | null>(null);
  const [sanitizingFollowUpsHistory, setSanitizingFollowUpsHistory] = useState(false);

  const updateSessionStatus = (status: AdminSessionStatus) => {
    sessionStatusRef.current = status;
    setSessionStatus(status);
    if (status === 'unauthenticated') setAuthenticatedAccount(null);
  };

  const sanitizeHistoryReturn = useCallback(() => {
    const url = new URL(window.location.href);
    const params = sanitizeFollowUpsHistoryQuery(url.pathname, url.search, true);
    if (!params) return;
    const query = params.toString();
    const targetPath = `${url.pathname}${query ? `?${query}` : ''}${url.hash}`;
    if (
      pendingFollowUpsSanitization.current?.pathname === url.pathname
      && pendingFollowUpsSanitization.current.query === query
    ) return;
    pendingFollowUpsSanitization.current = { pathname: url.pathname, query };
    setSanitizingFollowUpsHistory(true);
    router.replace(targetPath, { scroll: false });
  }, [router]);

  const verifySession = useCallback(async (hideUntilVerified = false, hideDocument = false) => {
    const generation = sessionCheckGeneration.current.start();
    if (hideUntilVerified) {
      setSessionMessage('Verifying your session…');
      updateSessionStatus('unavailable');
    }
    if (hideDocument) {
      hideDocumentUntilSessionVerified.current = true;
      document.documentElement.style.visibility = 'hidden';
    }
    const session = await fetchAuthenticatedSession();
    if (!mounted.current || !sessionCheckGeneration.current.isCurrent(generation)) return;
    const status = session.status;
    if (session.status === 'authenticated') setAuthenticatedAccount(session.account);
    const outcome = getSessionCheckResult(sessionStatusRef.current, status, hideUntilVerified);
    updateSessionStatus(outcome.status);
    if (outcome.redirectToLogin) {
      sessionCheckGeneration.current.invalidate();
      if (hideDocumentUntilSessionVerified.current) {
        window.location.replace('/login');
        return;
      }
      router.replace('/login');
      return;
    }
    if (hideDocumentUntilSessionVerified.current) {
      hideDocumentUntilSessionVerified.current = false;
      document.documentElement.style.visibility = '';
    }
    if (status === 'unavailable') {
      setSessionMessage('We could not verify your session because the authentication service is unavailable.');
    } else {
      setSessionMessage('');
    }
  }, [router]);

  useEffect(() => {
    mounted.current = true;
    const sessionChecks = sessionCheckGeneration.current;
    let routineCheckInFlight = false;
    let lastRoutineCheckAt = 0;
    const checkSessionWhenVisible = () => {
      if (routineCheckInFlight || Date.now() - lastRoutineCheckAt < 1000) return;
      routineCheckInFlight = true;
      lastRoutineCheckAt = Date.now();
      void verifySession().finally(() => {
        routineCheckInFlight = false;
      });
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') checkSessionWhenVisible();
    };
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) void verifySession(true, true);
    };
    const channel = typeof BroadcastChannel === 'undefined'
      ? undefined
      : new BroadcastChannel('admin-session');
    const onSessionInvalidated = () => {
      sessionChecks.invalidate();
      updateSessionStatus('unauthenticated');
      router.replace('/login');
    };
    channel?.addEventListener('message', onSessionInvalidated);
    const initialCheck = window.setTimeout(() => void verifySession(), 0);
    const interval = window.setInterval(() => void verifySession(), 15_000);
    window.addEventListener('focus', checkSessionWhenVisible);
    window.addEventListener('pageshow', onPageShow);
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      mounted.current = false;
      sessionChecks.invalidate();
      window.clearTimeout(initialCheck);
      window.clearInterval(interval);
      window.removeEventListener('focus', checkSessionWhenVisible);
      window.removeEventListener('pageshow', onPageShow);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      channel?.removeEventListener('message', onSessionInvalidated);
      channel?.close();
    };
  }, [router, verifySession]);

  useEffect(() => {
    const onPopState = () => sanitizeHistoryReturn();
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) sanitizeHistoryReturn();
    };
    window.addEventListener('popstate', onPopState);
    window.addEventListener('pageshow', onPageShow);
    return () => {
      window.removeEventListener('popstate', onPopState);
      window.removeEventListener('pageshow', onPageShow);
    };
  }, [sanitizeHistoryReturn]);

  useEffect(() => {
    const pending = pendingFollowUpsSanitization.current;
    const routeState = getFollowUpsSanitizationRouteState(pending, pathname, searchParams.toString());
    if (routeState === 'idle') return;
    pendingFollowUpsSanitization.current = null;
    setSanitizingFollowUpsHistory(false);
  }, [pathname, searchParams]);

  useEffect(() => {
    if (settingsRouteAccess === 'redirect') router.replace('/dashboard');
  }, [router, settingsRouteAccess]);

  const handleLogout = async () => {
    sessionCheckGeneration.current.invalidate();
    setAuthenticatedAccount(null);
    setLogoutError('');
    setSessionMessage('Signing out…');
    updateSessionStatus('unavailable');
    try {
      await fetchApi('/admin/logout', { method: 'POST', body: '{}' });
      updateSessionStatus('unauthenticated');
      if (typeof BroadcastChannel !== 'undefined') {
        const channel = new BroadcastChannel('admin-session');
        channel.postMessage('invalidated');
        channel.close();
      }
      router.replace('/login');
    } catch {
      setLogoutError('We could not complete sign out. Please retry after the authentication service is available.');
      await verifySession(true);
    }
  };

  if (sessionStatus !== 'authenticated') {
    const message = sessionStatus === 'unauthenticated'
      ? 'Your session has ended. Redirecting to sign in…'
      : sessionMessage || 'Verifying your session…';
    return (
      <div className="page-container">
        <section className="panel empty-state" role="alert">
          <strong>{message}</strong>
          {sessionStatus === 'unavailable' && (
            <button type="button" className="button primary" onClick={() => void verifySession()}>
              Retry
            </button>
          )}
          {logoutError && <p>{logoutError}</p>}
        </section>
      </div>
    );
  }

  if (settingsRouteAccess === 'checking' || settingsRouteAccess === 'redirect') {
    return (
      <div className="page-container">
        <section className="panel empty-state" role="status">
          <strong>{settingsRouteAccess === 'checking' ? 'Verifying administrator access…' : 'Returning to the dashboard…'}</strong>
        </section>
      </div>
    );
  }

  return (
    <div className={`dashboard-layout${sidebarCollapsed ? ' sidebar-is-collapsed' : ''}`}>
      <aside className="sidebar" aria-label="Dashboard sidebar">
        <div className="sidebar-brand-row">
          <Link
            href={navigationHref('/dashboard')}
            className="sidebar-brand"
            aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Overview'}
            title={sidebarCollapsed ? 'Expand sidebar' : 'Overview'}
            onClick={event => {
              if (!sidebarCollapsed) return;
              event.preventDefault();
              saveSidebarPreference(false);
            }}
          >
            <div className="brand-logo">
              <span className="brand-letter">G</span>
            </div>
            <div className="brand-info">
              <span className="brand-name">GenioBrain</span>
              <span className="brand-tag">IP SOLUTION</span>
            </div>
          </Link>
          <button
            type="button"
            className="sidebar-collapse-toggle"
            aria-label="Collapse sidebar"
            title="Collapse sidebar"
            onClick={() => saveSidebarPreference(true)}
          >
            <svg viewBox="0 0 20 20" fill="none" aria-hidden="true">
              <path d="m12 4-6 6 6 6" />
            </svg>
          </button>
        </div>

        <nav className="sidebar-nav" aria-label="Main navigation">
          <Link
            className={pathname === '/dashboard' ? 'nav-link active' : 'nav-link'}
            href={navigationHref('/dashboard')}
            aria-label="Overview"
            title="Overview"
          >
            <svg className="nav-icon" viewBox="0 0 20 20" fill="currentColor">
              <path d="M3 4a1 1 0 011-1h4a1 1 0 011 1v4a1 1 0 01-1 1H4a1 1 0 01-1-1V4zm8 0a1 1 0 011-1h4a1 1 0 011 1v2a1 1 0 01-1 1h-4a1 1 0 01-1-1V4zm0 6a1 1 0 011-1h4a1 1 0 011 1v6a1 1 0 01-1 1h-4a1 1 0 01-1-1v-6zM3 12a1 1 0 011-1h4a1 1 0 011 1v4a1 1 0 01-1 1H4a1 1 0 01-1-1v-4z" />
            </svg>
            <span>Overview</span>
          </Link>

          <Link
            className={pathname === '/dashboard/leads' || pathname.startsWith('/dashboard/leads/') ? 'nav-link active' : 'nav-link'}
            href={navigationHref('/dashboard/leads')}
            aria-label="Leads"
            title="Leads"
          >
            <svg className="nav-icon" viewBox="0 0 20 20" fill="currentColor">
              <path d="M9 6a3 3 0 11-6 0 3 3 0 016 0zM17 6a3 3 0 11-6 0 3 3 0 016 0zM12.93 17c.046-.327.07-.66.07-1a6.97 6.97 0 00-1.5-4.33A5 5 0 0119 16v1h-6.07zM6 11a5 5 0 015 5v1H1v-1a5 5 0 015-5z" />
            </svg>
            <span>Leads</span>
          </Link>

          <Link
            className={pathname.startsWith('/dashboard/conversations') ? 'nav-link active' : 'nav-link'}
            href={navigationHref('/dashboard/conversations')}
            aria-label="Incomplete Conversations"
            title="Incomplete Conversations"
          >
            <svg className="nav-icon" viewBox="0 0 20 20" fill="currentColor">
              <path fillRule="evenodd" d="M18 10c0 3.866-3.582 7-8 7a8.841 8.841 0 01-4.083-.98L2 17l1.338-3.123C2.493 12.767 2 11.434 2 10c0-3.866 3.582-7 8-7s8 3.134 8 7zM7 9H5v2h2V9zm8 0h-2v2h2V9zM9 9h2v2H9V9z" clipRule="evenodd" />
            </svg>
            <span>Incomplete Conversations</span>
          </Link>

          <Link
            className={pathname.startsWith('/dashboard/follow-ups') ? 'nav-link active' : 'nav-link'}
            href={navigationHref('/dashboard/follow-ups')}
            aria-label="Follow-ups"
            title="Follow-ups"
          >
            <svg className="nav-icon" viewBox="0 0 20 20" fill="currentColor">
              <path fillRule="evenodd" d="M6 2a1 1 0 00-1 1v1H4a2 2 0 00-2 2v10a2 2 0 002 2h12a2 2 0 002-2V6a2 2 0 00-2-2h-1V3a1 1 0 10-2 0v1H7V3a1 1 0 00-1-1zm0 5a1 1 0 000 2h8a1 1 0 100-2H6z" clipRule="evenodd" />
            </svg>
            <span>Follow-ups</span>
          </Link>

          {shouldShowAdminSettings(authenticatedAccount?.role ?? null) && (
            <Link
              className={isSettingsNavigationActive(pathname) ? 'nav-link active' : 'nav-link'}
              href={navigationHref('/dashboard/settings')}
              aria-label="Settings"
              title="Settings"
            >
              <svg className="nav-icon" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
                <path d="M11.9 2.5a1 1 0 00-1.8 0l-.4 1a6.8 6.8 0 00-1.4.6l-1-.4a1 1 0 00-1.3.5l-.9 1.6a1 1 0 00.3 1.3l.8.7a6.6 6.6 0 000 1.4l-.8.7a1 1 0 00-.3 1.3l.9 1.6a1 1 0 001.3.5l1-.4c.4.3.9.5 1.4.6l.4 1a1 1 0 001.8 0l.4-1a6.8 6.8 0 001.4-.6l1 .4a1 1 0 001.3-.5l.9-1.6a1 1 0 00-.3-1.3l-.8-.7a6.6 6.6 0 000-1.4l.8-.7a1 1 0 00.3-1.3l-.9-1.6a1 1 0 00-1.3-.5l-1 .4a6.8 6.8 0 00-1.4-.6l-.4-1zM11 7a2 2 0 110 4 2 2 0 010-4z" />
              </svg>
              <span>Settings</span>
            </Link>
          )}

        </nav>

        <div className="sidebar-footer">
          <div className="user-profile-pill">
            {!sidebarCollapsed && <div className="user-avatar">{authenticatedAccount?.username.slice(0, 1).toUpperCase() ?? ''}</div>}
            <div className="user-meta">
              <span className="user-name">{authenticatedAccount?.username ?? ''}</span>
              <span className="user-role">
                {authenticatedAccount?.role === 'ADMIN'
                  ? 'Administrator'
                  : authenticatedAccount?.role === 'CLIENT' ? 'Client' : ''}
              </span>
            </div>
            <button className="logout-icon-btn" onClick={handleLogout} title="Sign out" aria-label="Sign out">
              <svg viewBox="0 0 20 20" fill="currentColor">
                <path fillRule="evenodd" d="M3 3a1 1 0 00-1 1v12a1 1 0 102 0V4a1 1 0 00-1-1zm10.293 9.293a1 1 0 001.414 1.414l3-3a1 1 0 000-1.414l-3-3a1 1 0 10-1.414 1.414L14.586 9H7a1 1 0 100 2h7.586l-1.293 1.293z" clipRule="evenodd" />
              </svg>
            </button>
          </div>
        </div>
      </aside>

      <main className="dashboard-main">
        {logoutError && <div className="alert error-panel" role="alert">{logoutError}</div>}
        {sessionStatus === 'authenticated' && sessionMessage && (
          <div className="alert session-warning" role="status">
            <span>{sessionMessage}</span>
            <button type="button" className="button" onClick={() => void verifySession()}>
              Retry
            </button>
          </div>
        )}
        {!sanitizingFollowUpsHistory && children}
      </main>
    </div>
  );
}

export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  return (
    <Suspense fallback={<div className="dashboard-layout">{children}</div>}>
      <DashboardLayoutContent>{children}</DashboardLayoutContent>
    </Suspense>
  );
}
