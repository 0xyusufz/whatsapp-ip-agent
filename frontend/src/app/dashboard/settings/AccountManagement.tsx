"use client";

import { FormEvent, useCallback, useEffect, useState } from 'react';
import { ApiError } from '@/lib/api';
import {
  createClientAccount,
  listManagedAccounts,
  ManagedAccount,
  resetClientAccountPassword,
  setClientAccountEnabled
} from '@/lib/accountManagement';

type AccessState = 'checking' | 'administrator' | 'not-administrator' | 'unavailable';

function getErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 400) return error.message || 'Check the account details and try again.';
    if (error.status === 403) return 'Only administrators can manage client accounts.';
    if (error.status === 404) return 'That account could not be found. Refresh the list and try again.';
    if (error.status === 409) return error.message || 'The account could not be updated.';
    if (error.status >= 500) return 'The account service is temporarily unavailable. Please try again.';
  }
  return 'We could not complete the request. Check your connection and try again.';
}

function passwordIsValid(password: string): boolean {
  return password.length >= 12 && new TextEncoder().encode(password).length <= 72;
}

export default function AccountManagement() {
  const [access, setAccess] = useState<AccessState>('checking');
  const [accounts, setAccounts] = useState<ManagedAccount[]>([]);
  const [loading, setLoading] = useState(false);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [resetAccountId, setResetAccountId] = useState<string | null>(null);
  const [resetPassword, setResetPassword] = useState('');
  const [busyAccountId, setBusyAccountId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const refreshAccounts = useCallback(async () => {
    const result = await listManagedAccounts();
    setAccounts(result.filter(account => account.role === 'CLIENT'));
  }, []);

  useEffect(() => {
    let active = true;
    void listManagedAccounts().then(result => {
      if (!active) return;
      setAccounts(result.filter(account => account.role === 'CLIENT'));
      setAccess('administrator');
    }).catch(loadError => {
      if (!active) return;
      if (loadError instanceof ApiError && loadError.status === 403) {
        setAccess('not-administrator');
        return;
      }
      if (loadError instanceof ApiError && loadError.status === 401) {
        setAccess('not-administrator');
        return;
      }
      setAccess('unavailable');
      setError(getErrorMessage(loadError));
    });
    return () => {
      active = false;
    };
  }, []);

  const refreshAfterAction = async () => {
    setLoading(true);
    try {
      await refreshAccounts();
    } catch (refreshError) {
      setError(getErrorMessage(refreshError));
    } finally {
      setLoading(false);
    }
  };

  const handleCreate = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const submittedPassword = password;
    setPassword('');
    setError('');
    setSuccess('');
    setCreating(true);
    try {
      await createClientAccount(username, submittedPassword);
      setUsername('');
      setSuccess('Client account created.');
      await refreshAfterAction();
    } catch (createError) {
      setError(getErrorMessage(createError));
    } finally {
      setCreating(false);
    }
  };

  const handleEnabledChange = async (account: ManagedAccount) => {
    setBusyAccountId(account.id);
    setError('');
    setSuccess('');
    try {
      await setClientAccountEnabled(account.id, !account.enabled);
      setSuccess(`Account ${account.enabled ? 'disabled' : 'enabled'}.`);
      await refreshAfterAction();
    } catch (updateError) {
      setError(getErrorMessage(updateError));
    } finally {
      setBusyAccountId(null);
    }
  };

  const handlePasswordReset = async (event: FormEvent<HTMLFormElement>, account: ManagedAccount) => {
    event.preventDefault();
    const submittedPassword = resetPassword;
    setResetPassword('');
    setError('');
    setSuccess('');
    setBusyAccountId(account.id);
    try {
      await resetClientAccountPassword(account.id, submittedPassword);
      setResetAccountId(null);
      setSuccess(`Password reset for ${account.username}. They will need to sign in again.`);
      await refreshAfterAction();
    } catch (resetError) {
      setError(getErrorMessage(resetError));
    } finally {
      setBusyAccountId(null);
    }
  };

  if (access === 'checking' || access === 'not-administrator') return null;
  if (access === 'unavailable') {
    return <p className="account-management-note" role="status">Account management access could not be verified.</p>;
  }

  return (
    <section className="panel account-management-panel" aria-labelledby="accounts-title">
      <div className="account-management-heading">
        <div>
          <p className="eyebrow">Administration</p>
          <h2 id="accounts-title">Client accounts</h2>
          <p className="page-subtitle">Create and manage client access to the dashboard.</p>
        </div>
        <span className="record-count">{accounts.length} clients</span>
      </div>

      {error && <div className="alert error-panel" role="alert">{error}</div>}
      {success && <div className="account-management-success" role="status">{success}</div>}

      <form className="account-create-form" onSubmit={handleCreate}>
        <h3>Create client account</h3>
        <div className="account-form-grid">
          <div className="account-form-field">
            <label htmlFor="client-username">Username</label>
            <input
              autoComplete="off"
              id="client-username"
              maxLength={128}
              onChange={event => setUsername(event.target.value)}
              required
              value={username}
            />
            <span>Username matching is case-insensitive.</span>
          </div>
          <div className="account-form-field">
            <label htmlFor="client-password">Temporary password</label>
            <input
              autoComplete="new-password"
              id="client-password"
              maxLength={72}
              minLength={12}
              onChange={event => setPassword(event.target.value)}
              required
              type="password"
              value={password}
            />
            <span>At least 12 characters; at most 72 UTF-8 bytes.</span>
          </div>
        </div>
        <button className="button primary account-action-button" disabled={creating || !passwordIsValid(password)} type="submit">
          {creating ? 'Creating…' : 'Create client'}
        </button>
      </form>

      <div className="account-list-heading">
        <h3>Clients</h3>
        <button
          className="button subtle account-action-button"
          disabled={loading}
          onClick={() => { void refreshAfterAction(); }}
          type="button"
        >
          Refresh
        </button>
      </div>

      {accounts.length === 0 ? (
        <p className="account-management-note">{loading ? 'Refreshing accounts…' : 'No client accounts yet.'}</p>
      ) : (
        <div className="account-list" aria-busy={loading}>
          {accounts.map(account => (
            <article className="account-row" key={account.id}>
              <div className="account-row-main">
                <div>
                  <strong className="account-username">{account.username}</strong>
                  <span className={`account-status ${account.enabled ? 'is-enabled' : 'is-disabled'}`}>
                    {account.enabled ? 'Enabled' : 'Disabled'}
                  </span>
                </div>
                <div className="account-row-actions">
                  <button
                    className="button subtle account-action-button"
                    disabled={busyAccountId === account.id}
                    onClick={() => { void handleEnabledChange(account); }}
                    type="button"
                  >
                    {account.enabled ? 'Disable' : 'Enable'}
                  </button>
                  <button
                    className="button subtle account-action-button"
                    disabled={busyAccountId === account.id}
                    onClick={() => {
                      setError('');
                      setSuccess('');
                      setResetPassword('');
                      setResetAccountId(resetAccountId === account.id ? null : account.id);
                    }}
                    type="button"
                  >
                    Reset password
                  </button>
                </div>
              </div>
              {resetAccountId === account.id && (
                <form className="account-reset-form" onSubmit={event => { void handlePasswordReset(event, account); }}>
                  <div className="account-form-field">
                    <label htmlFor={`reset-password-${account.id}`}>New password for {account.username}</label>
                    <input
                      autoComplete="new-password"
                      id={`reset-password-${account.id}`}
                      maxLength={72}
                      minLength={12}
                      onChange={event => setResetPassword(event.target.value)}
                      required
                      type="password"
                      value={resetPassword}
                    />
                  </div>
                  <button
                    className="button primary account-action-button"
                    disabled={busyAccountId === account.id || !passwordIsValid(resetPassword)}
                    type="submit"
                  >
                    {busyAccountId === account.id ? 'Saving…' : 'Save new password'}
                  </button>
                </form>
              )}
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
