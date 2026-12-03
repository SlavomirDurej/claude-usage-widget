'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeUsageLimits, isSessionLimitRemoved } = require('../src/normalize-usage-limits');

const weeklyAll = { kind: 'weekly_all', group: 'weekly', percent: 52, resets_at: '2026-12-04T05:00:00Z', scope: null, is_active: true };
const fableScoped = {
  kind: 'weekly_scoped', group: 'weekly', percent: 20, resets_at: '2026-12-04T05:00:00Z',
  scope: { model: { id: null, display_name: 'Fable' }, surface: null }, is_active: false
};
const session = { kind: 'session', group: 'session', percent: 22, resets_at: '2026-12-02T08:00:00Z', scope: null };

// Shape observed on an Ultra account after the 5-hour limit was removed (Dec 2026).
function ultraPayload() {
  return {
    five_hour: null,
    seven_day: { utilization: 52, resets_at: '2026-12-04T05:00:00Z' },
    seven_day_sonnet: null,
    limits: [{ ...weeklyAll }, structuredClone(fableScoped)]
  };
}

test('Ultra payload without a session limit is detected as removed', () => {
  assert.equal(isSessionLimitRemoved(ultraPayload()), true);
});

test('idle window with a session entry in limits is not removed', () => {
  assert.equal(isSessionLimitRemoved({ five_hour: null, limits: [{ ...session, percent: 0, resets_at: null }, weeklyAll] }), false);
});

test('populated five_hour is never removed, even if limits lacks a session entry', () => {
  assert.equal(isSessionLimitRemoved({ five_hour: { utilization: 10, resets_at: null }, limits: [weeklyAll] }), false);
});

test('legacy payload without a limits array keeps the session row', () => {
  assert.equal(isSessionLimitRemoved({ five_hour: null }), false);
  assert.equal(isSessionLimitRemoved({}), false);
});

test('new or free account with an empty limits array keeps the session row', () => {
  assert.equal(isSessionLimitRemoved({ five_hour: null, seven_day: null, limits: [] }), false);
});

test('null and undefined input are not removed', () => {
  assert.equal(isSessionLimitRemoved(null), false);
  assert.equal(isSessionLimitRemoved(undefined), false);
});

test('normalizeUsageLimits still maps scoped limits on a payload without a session limit', () => {
  const data = normalizeUsageLimits(ultraPayload());
  assert.deepEqual(data.seven_day_fable, { utilization: 20, resets_at: '2026-12-04T05:00:00Z' });
  assert.equal(isSessionLimitRemoved(data), true);
});
