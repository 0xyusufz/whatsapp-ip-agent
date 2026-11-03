import assert from 'node:assert/strict';
import test from 'node:test';
import { getSettingsRouteAccess } from './DashboardShell';

const settingsPaths = [
  '/dashboard/settings',
  '/dashboard/settings/accounts',
  '/dashboard/settings/login-activity',
  '/dashboard/settings/login-activity/account-123'
];

test('Settings routes wait for role resolution and allow administrators', () => {
  for (const pathname of settingsPaths) {
    assert.equal(getSettingsRouteAccess(pathname, null), 'checking', pathname);
    assert.equal(getSettingsRouteAccess(pathname, 'ADMIN'), 'allowed', pathname);
  }
});

test('Settings routes deny clients regardless of trailing slash', () => {
  for (const pathname of settingsPaths) {
    assert.equal(getSettingsRouteAccess(pathname, 'CLIENT'), 'redirect', pathname);
    assert.equal(getSettingsRouteAccess(`${pathname}/`, 'CLIENT'), 'redirect', `${pathname}/`);
  }
});

test('unrelated dashboard paths remain unaffected', () => {
  for (const pathname of ['/dashboard', '/dashboard/leads', '/dashboard/follow-ups/']) {
    assert.equal(getSettingsRouteAccess(pathname, null), 'not-settings', pathname);
    assert.equal(getSettingsRouteAccess(pathname, 'CLIENT'), 'not-settings', pathname);
    assert.equal(getSettingsRouteAccess(pathname, 'ADMIN'), 'not-settings', pathname);
  }
});
