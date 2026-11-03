import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createClientAccount,
  filterManagedAccounts,
  listManagedAccounts,
  resetClientAccountPassword,
  setClientAccountEnabled
} from './accountManagement';
import { ApiError } from './api';

test('account management requests use the implemented admin API contracts', async (t) => {
  const calls: Array<{ url: string; method: string; body: string | undefined }> = [];
  const responses = [
    { accounts: [] },
    { account: { id: 'account-1' } },
    { account: { id: 'account-1' } },
    { account: { id: 'account-1' } }
  ];
  t.mock.method(globalThis, 'fetch', async (
    input: Parameters<typeof fetch>[0],
    init?: Parameters<typeof fetch>[1]
  ) => {
    calls.push({
      url: String(input),
      method: init?.method ?? 'GET',
      body: typeof init?.body === 'string' ? init.body : undefined
    });
    const body = responses.shift();
    assert.ok(body);
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    });
  });

  await listManagedAccounts();
  await createClientAccount('client.one', 'a sufficiently long password');
  await setClientAccountEnabled('account/one', false);
  await resetClientAccountPassword('account/one', 'a different long password');

  assert.deepStrictEqual(calls, [
    { url: '/api/admin/accounts', method: 'GET', body: undefined },
    {
      url: '/api/admin/accounts',
      method: 'POST',
      body: JSON.stringify({ username: 'client.one', password: 'a sufficiently long password' })
    },
    {
      url: '/api/admin/accounts/account%2Fone',
      method: 'PATCH',
      body: JSON.stringify({ enabled: false })
    },
    {
      url: '/api/admin/accounts/account%2Fone/password',
      method: 'POST',
      body: JSON.stringify({ password: 'a different long password' })
    }
  ]);
});

test('account management helper preserves backend duplicate-username errors', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => new Response(
    JSON.stringify({ error: 'An account with that username already exists' }),
    { status: 409, headers: { 'Content-Type': 'application/json' } }
  ));

  await assert.rejects(
    createClientAccount('client.one', 'a sufficiently long password'),
    error => error instanceof ApiError &&
      error.status === 409 &&
      error.message === 'An account with that username already exists'
  );
});

test('account directory filters all account roles and retains accounts without known activity', () => {
  const accounts = [
    { id: 'admin', username: 'owner', role: 'ADMIN' as const, enabled: true, createdAt: '', updatedAt: '' },
    { id: 'client', username: 'client.one', role: 'CLIENT' as const, enabled: false, createdAt: '', updatedAt: '' }
  ];
  assert.deepStrictEqual(filterManagedAccounts(accounts, ''), accounts);
  assert.deepStrictEqual(filterManagedAccounts(accounts, 'administrator'), [accounts[0]]);
  assert.deepStrictEqual(filterManagedAccounts(accounts, 'disabled'), [accounts[1]]);
});
