export function getAccountLoginActivityPath(accountId: string): string {
  return `/dashboard/settings/login-activity/${encodeURIComponent(accountId)}`;
}

export function getSettingsTab(pathname: string): 'accounts' | 'activity' {
  return pathname === '/dashboard/settings/accounts' || pathname.startsWith('/dashboard/settings/accounts/')
    ? 'accounts'
    : 'activity';
}
