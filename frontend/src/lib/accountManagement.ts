import { fetchApi } from './api';

export interface ManagedAccount {
  id: string;
  username: string;
  role: 'ADMIN' | 'CLIENT';
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

interface AccountResponse {
  account: ManagedAccount;
}

interface AccountsResponse {
  accounts: ManagedAccount[];
}

export async function listManagedAccounts(): Promise<ManagedAccount[]> {
  const response = await fetchApi('/admin/accounts') as AccountsResponse;
  return response.accounts;
}

export function filterManagedAccounts(accounts: ManagedAccount[], query: string): ManagedAccount[] {
  const normalizedQuery = query.trim().toLocaleLowerCase();
  if (!normalizedQuery) return accounts;
  return accounts.filter(account =>
    account.username.toLocaleLowerCase().includes(normalizedQuery) ||
    (account.role === 'ADMIN' ? 'administrator' : 'client').includes(normalizedQuery) ||
    (account.enabled ? 'enabled' : 'disabled').includes(normalizedQuery)
  );
}

export async function createClientAccount(username: string, password: string): Promise<ManagedAccount> {
  const response = await fetchApi('/admin/accounts', {
    method: 'POST',
    body: JSON.stringify({ username, password })
  }) as AccountResponse;
  return response.account;
}

export async function setClientAccountEnabled(
  accountId: string,
  enabled: boolean
): Promise<ManagedAccount> {
  const response = await fetchApi(`/admin/accounts/${encodeURIComponent(accountId)}`, {
    method: 'PATCH',
    body: JSON.stringify({ enabled })
  }) as AccountResponse;
  return response.account;
}

export async function resetClientAccountPassword(accountId: string, password: string): Promise<ManagedAccount> {
  const response = await fetchApi(
    `/admin/accounts/${encodeURIComponent(accountId)}/password`,
    {
      method: 'POST',
      body: JSON.stringify({ password })
    }
  ) as AccountResponse;
  return response.account;
}
