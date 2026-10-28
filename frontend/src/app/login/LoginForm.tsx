"use client";

import { useRef, useState } from 'react';
import { ApiError, fetchApi } from '@/lib/api';
import { getLoginErrorMessage } from './loginMessages';

export default function LoginForm() {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState('');
  const requestInProgress = useRef(false);

  const handleLogin = async (event: React.FormEvent) => {
    event.preventDefault();
    if (requestInProgress.current) return;

    requestInProgress.current = true;
    setIsSubmitting(true);
    setError('');
    try {
      await fetchApi('/admin/login', {
        method: 'POST',
        body: JSON.stringify({ username, password }),
      });
      window.location.replace('/dashboard');
    } catch (loginError) {
      setError(loginError instanceof ApiError
        ? getLoginErrorMessage(loginError.status)
        : getLoginErrorMessage(undefined, loginError instanceof TypeError));
    } finally {
      requestInProgress.current = false;
      setIsSubmitting(false);
    }
  };

  return (
    <main className="login-page">
      <section className="login-card" aria-labelledby="login-title">
        <header className="login-brand">
          <span className="login-brand-mark" aria-hidden="true">G</span>
          <span className="login-brand-name">
            GenioBrain
            <span className="login-brand-caption">IP SOLUTION</span>
          </span>
        </header>

        <div className="login-intro">
          <p className="login-eyebrow">ADMINISTRATOR PORTAL</p>
          <h1 id="login-title">Welcome back</h1>
          <p>Sign in to manage your enquiries and conversations.</p>
        </div>

        <form aria-busy={isSubmitting} onSubmit={handleLogin} className="login-form">
          {error && <div className="login-error" role="alert" aria-live="assertive">{error}</div>}

          <div className="login-field">
            <label htmlFor="username">Username</label>
            <input
              autoComplete="username"
              autoCapitalize="none"
              disabled={isSubmitting}
              id="username"
              name="username"
              onChange={event => setUsername(event.target.value)}
              required
              value={username}
            />
          </div>

          <div className="login-field">
            <label htmlFor="password">Password</label>
            <div className="login-password-control">
              <input
                autoComplete="current-password"
                disabled={isSubmitting}
                id="password"
                name="password"
                onChange={event => setPassword(event.target.value)}
                required
                type={showPassword ? 'text' : 'password'}
                value={password}
              />
              <button
                aria-controls="password"
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                aria-pressed={showPassword}
                className="login-password-toggle"
                disabled={isSubmitting}
                onClick={() => setShowPassword(visible => !visible)}
                type="button"
              >
                {showPassword ? 'Hide' : 'Show'}
              </button>
            </div>
          </div>

          <button className="login-submit" disabled={isSubmitting} type="submit">
            {isSubmitting && <span className="login-spinner" aria-hidden="true" />}
            <span aria-atomic="true" aria-live="polite">
              {isSubmitting ? 'Signing in…' : 'Sign in'}
            </span>
          </button>
        </form>

        <p className="login-security-note">Secure access for your administration team</p>
      </section>
    </main>
  );
}
