"use client";

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { getSettingsTab } from '@/lib/settingsNavigation';

export default function SettingsNavigation() {
  const pathname = usePathname();
  const activeTab = getSettingsTab(pathname);
  return (
    <nav className="settings-tabs" aria-label="Settings pages">
      <Link
        aria-current={activeTab === 'accounts' ? 'page' : undefined}
        className={`settings-tab${activeTab === 'accounts' ? ' is-active' : ''}`}
        href="/dashboard/settings/accounts"
      >
        Client Accounts
      </Link>
      <Link
        aria-current={activeTab === 'activity' ? 'page' : undefined}
        className={`settings-tab${activeTab === 'activity' ? ' is-active' : ''}`}
        href="/dashboard/settings/login-activity"
      >
        Login Activity
      </Link>
    </nav>
  );
}
