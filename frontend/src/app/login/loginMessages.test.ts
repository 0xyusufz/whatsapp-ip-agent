import test from 'node:test';
import assert from 'node:assert/strict';
import { getLoginErrorMessage } from './loginMessages';

test('uses a generic message for invalid credentials', () => {
  assert.strictEqual(
    getLoginErrorMessage(401),
    'Invalid username or password. Please try again.'
  );
});

test('shows the fixed retry window for a rate-limited login', () => {
  assert.strictEqual(
    getLoginErrorMessage(429),
    'Too many login attempts. Please try again in 15 minutes.'
  );
});

test('uses safe, distinct messages for network, malformed, server, and other HTTP errors', () => {
  assert.strictEqual(
    getLoginErrorMessage(undefined, true),
    'Unable to connect right now. Check your connection and try again.'
  );
  assert.strictEqual(
    getLoginErrorMessage(undefined),
    "We couldn't complete the sign-in request. Please refresh and try again."
  );
  assert.strictEqual(
    getLoginErrorMessage(503),
    'Sign-in is temporarily unavailable. Please try again shortly.'
  );
  assert.strictEqual(
    getLoginErrorMessage(403),
    "We couldn't complete the sign-in request. Please refresh and try again."
  );
});
