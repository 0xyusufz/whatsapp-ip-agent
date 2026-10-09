import assert from 'node:assert/strict';
import test from 'node:test';
import {
  formatIstDateTime,
  instantToIstWallClock,
  istWallClockToISOString,
  parseIstWallClock
} from './followUpDateTime';

test('converts an IST wall-clock selection to its UTC instant', () => {
  assert.strictEqual(
    istWallClockToISOString('2026-10-08T00:00'),
    '2026-10-07T18:30:00.000Z'
  );
});

test('UTC to IST wall-clock to UTC round trips preserve the instant', () => {
  for (const instant of [
    '2026-10-07T18:30:00.000Z',
    '2026-10-07T18:29:37.123Z',
    '2026-10-08T18:30:00.000Z'
  ]) {
    const wallClock = instantToIstWallClock(instant);
    assert.ok(wallClock);
    assert.strictEqual(istWallClockToISOString(wallClock), new Date(instant).toISOString());
  }
});

test('an unchanged reschedule preserves the exact stored timestamp', () => {
  const stored = '2026-10-07T18:29:37.123Z';
  const wallClock = instantToIstWallClock(stored);
  assert.ok(wallClock);
  assert.strictEqual(istWallClockToISOString(wallClock, stored), stored);
});

test('rejects invalid or normalized IST calendar values', () => {
  assert.strictEqual(parseIstWallClock('2026-02-30T10:00'), null);
  assert.strictEqual(parseIstWallClock('2026-10-08T24:00'), null);
  assert.strictEqual(parseIstWallClock('2026-10-08T10:60'), null);
  assert.strictEqual(parseIstWallClock('2026-10-08 10:00'), null);
});

test('formats a follow-up timestamp using the IST wall-clock and label', () => {
  assert.strictEqual(
    formatIstDateTime('2026-10-07T18:30:00.000Z'),
    '08 Oct 2026, 12:00 AM IST'
  );
});
