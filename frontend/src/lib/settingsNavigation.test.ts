import test from 'node:test';
import assert from 'node:assert/strict';
import { getAccountLoginActivityPath, getSettingsTab } from './settingsNavigation';

test('Settings exposes exactly the account and activity tabs across nested routes', () => {
  assert.equal(getSettingsTab('/dashboard/settings/accounts'), 'accounts');
  assert.equal(getSettingsTab('/dashboard/settings/accounts/client'), 'accounts');
  assert.equal(getSettingsTab('/dashboard/settings/login-activity'), 'activity');
  assert.equal(getSettingsTab('/dashboard/settings/login-activity/client'), 'activity');
});

test('account activity detail paths safely encode account IDs', () => {
  assert.equal(
    getAccountLoginActivityPath('account/one'),
    '/dashboard/settings/login-activity/account%2Fone'
  );
});
