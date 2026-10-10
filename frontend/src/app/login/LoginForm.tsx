"use client";

import { useState } from 'react';
import { fetchApi } from '@/lib/api';

export default function LoginForm() {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');

  const handleLogin = async (event: React.FormEvent) => {
    event.preventDefault();
    setError('');
    try {
      await fetchApi('/admin/login', {
        method: 'POST',
        body: JSON.stringify({ username, password }),
      });
      window.location.replace('/dashboard');
    } catch {
      setError('Invalid credentials');
    }
  };

  return (
    <div className="login-container">
      <form onSubmit={handleLogin} className="login-form">
        <h1>Admin Login</h1>
        {error && <div className="error">{error}</div>}
        <div className="form-group">
          <label htmlFor="username">Username</label>
          <input id="username" type="text" value={username} onChange={event => setUsername(event.target.value)} required />
        </div>
        <div className="form-group">
          <label htmlFor="password">Password</label>
          <input id="password" type="password" value={password} onChange={event => setPassword(event.target.value)} required />
        </div>
        <button type="submit">Login</button>
      </form>
    </div>
  );
}
