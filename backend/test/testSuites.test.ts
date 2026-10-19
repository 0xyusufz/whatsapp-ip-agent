import test from 'node:test';
import assert from 'node:assert/strict';
import { validateTestFileClassification } from './testSuites';

test('rejects duplicate entries within either classification list', () => {
  assert.throws(
    () => validateTestFileClassification(['one.test.ts'], ['one.test.ts', 'one.test.ts'], []),
    /duplicate unit entries: one\.test\.ts/
  );
  assert.throws(
    () => validateTestFileClassification(['one.test.ts'], [], ['one.test.ts', 'one.test.ts']),
    /duplicate integration entries: one\.test\.ts/
  );
});

test('rejects files classified as both unit and integration', () => {
  assert.throws(
    () => validateTestFileClassification(
      ['one.test.ts'],
      ['one.test.ts'],
      ['one.test.ts']
    ),
    /classified as both unit and integration: one\.test\.ts/
  );
});

test('retains checks for unclassified and missing test files', () => {
  assert.throws(
    () => validateTestFileClassification(['one.test.ts', 'unlisted.test.ts'], ['one.test.ts'], []),
    /unclassified: unlisted\.test\.ts/
  );
  assert.throws(
    () => validateTestFileClassification([], ['missing.test.ts'], []),
    /missing: missing\.test\.ts/
  );
});
