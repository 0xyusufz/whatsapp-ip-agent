import assert from 'node:assert/strict';
import test from 'node:test';
import { isAllowedRequestOrigin } from '../src/middleware/auth';

test('request Origin must exactly match the configured frontend origin', () => {
  assert.strictEqual(
    isAllowedRequestOrigin('http://localhost:3000', 'http://localhost:3000'),
    true
  );
  assert.strictEqual(
    isAllowedRequestOrigin('https://localhost', 'https://localhost'),
    true
  );
  assert.strictEqual(
    isAllowedRequestOrigin('https://localhost:3000', 'https://localhost'),
    false
  );
  assert.strictEqual(
    isAllowedRequestOrigin('http://localhost:3001', 'http://localhost:3000'),
    false
  );
  assert.strictEqual(
    isAllowedRequestOrigin('https://attacker.example', 'http://localhost:3000'),
    false
  );
  assert.strictEqual(isAllowedRequestOrigin(undefined, 'http://localhost:3000'), false);
});

test('invalid configured Origin is reported instead of accepted', () => {
  assert.throws(
    () => isAllowedRequestOrigin('http://localhost:3000', 'not-an-origin'),
    /CORS_ORIGIN must be a valid absolute origin/
  );
});
