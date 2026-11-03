"use client";

import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { ApiError } from '@/lib/api';
import { filterManagedAccounts, listManagedAccounts, ManagedAccount } from '@/lib/accountManagement';
import { getAccountLoginActivityPath } from '@/lib/settingsNavigation';

function roleLabel(role: ManagedAccount['role']): string {
  return role === 'ADMIN' ? 'Administrator' : 'Client';
}

export default function LoginActivity() {
  const [accounts, setAccounts] = useState<ManagedAccount[]>([]);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [denied, setDenied] = useState(false);

  useEffect(() => {
    let active = true;
    void listManagedAccounts().then(result => {
      if (!active) return;
      setAccounts(result);
      setDenied(false);
    }).catch(loadError => {
      if (!active) return;
      if (loadError instanceof ApiError && (loadError.status === 401 || loadError.status === 403)) {
        setDenied(true);
      } else {
        setError('Accounts could not be loaded. Check your connection and try again.');
      }
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, []);

  const filteredAccounts = useMemo(() => filterManagedAccounts(accounts, search), [accounts, search]);

  if (denied) return null;

  return (
    <section className="panel login-activity-panel account-directory" aria-labelledby="login-activity-title">
      <div className="login-activity-heading">
        <div>
          <p className="eyebrow">Account history</p>
          <h2 id="login-activity-title">Login Activity</h2>
          <p className="page-subtitle">Choose an administrator or client account to review its recorded session history.</p>
        </div>
        <span className="record-count">{accounts.length} accounts</span>
      </div>

      <label className="account-directory-search">
        <span>Search accounts</span>
        <input
          autoComplete="off"
          onChange={event => setSearch(event.target.value)}
          placeholder="Search username, role, or status"
          type="search"
          value={search}
        />
      </label>

      {error && <div className="alert error-panel" role="alert">{error}</div>}
      {loading ? (
        <p className="account-management-note" role="status">Loading accounts…</p>
      ) : filteredAccounts.length ? (
        <div className="account-directory-list" aria-busy={loading}>
          {filteredAccounts.map(account => (
            <Link
              className="account-directory-row"
              href={getAccountLoginActivityPath(account.id)}
              key={account.id}
            >
              <span className="account-directory-avatar" aria-hidden="true">
                {account.username.slice(0, 1).toLocaleUpperCase()}
              </span>
              <span className="account-directory-main">
                <strong>{account.username}</strong>
                <span>{roleLabel(account.role)}</span>
              </span>
              <span className={`account-status ${account.enabled ? 'is-enabled' : 'is-disabled'}`}>
                {account.enabled ? 'Enabled' : 'Disabled'}
              </span>
              <span className="account-directory-arrow" aria-hidden="true">→</span>
            </Link>
          ))}
        </div>
      ) : (
        <p className="account-management-note" role="status">
          {error ? 'The account directory is unavailable.' : accounts.length ? 'No accounts match your search.' : 'No accounts are available.'}
        </p>
      )}
    </section>
  );
}
