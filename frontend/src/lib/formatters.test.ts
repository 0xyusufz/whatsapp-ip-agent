import assert from 'node:assert/strict';
import test from 'node:test';
import { formatPreferredChannel, formatQuestionnaireProgress } from './formatters';

test('formatPreferredChannel maps supported questionnaire values to readable labels', () => {
  assert.strictEqual(formatPreferredChannel('1'), 'WhatsApp');
  assert.strictEqual(formatPreferredChannel('2'), 'Phone Call');
  assert.strictEqual(formatPreferredChannel('3'), 'Email');
  assert.strictEqual(formatPreferredChannel('4'), 'Online Consultation');
});

test('formatPreferredChannel safely handles missing, whitespace, and unknown values', () => {
  assert.strictEqual(formatPreferredChannel(undefined), '—');
  assert.strictEqual(formatPreferredChannel(null), '—');
  assert.strictEqual(formatPreferredChannel('  '), '—');
  assert.strictEqual(formatPreferredChannel(' 2 '), 'Phone Call');
  assert.strictEqual(formatPreferredChannel('5'), 'Unknown (5)');
  assert.strictEqual(formatPreferredChannel('mobile'), 'Unknown (mobile)');
});

test('formatPreferredChannel treats inherited property names as unknown strings', () => {
  for (const value of ['__proto__', 'constructor', 'toString']) {
    const formatted = formatPreferredChannel(value);
    assert.strictEqual(typeof formatted, 'string');
    assert.strictEqual(formatted, `Unknown (${value})`);
  }
});

test('formatQuestionnaireProgress labels indeterminate flow as unavailable', () => {
  assert.strictEqual(
    formatQuestionnaireProgress({ answered: 0, total: 0, percentage: 0 }),
    'Progress unavailable'
  );
});

test('formatQuestionnaireProgress retains the known-flow answer count', () => {
  assert.strictEqual(
    formatQuestionnaireProgress({ answered: 2, total: 10, percentage: 20 }),
    '2 of 10 questions (20%)'
  );
});
