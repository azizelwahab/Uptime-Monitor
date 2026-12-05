import assert from 'node:assert/strict';
import test from 'node:test';
import {
  certificateState,
  completedHour,
  coverageWindow,
  heartbeatWindowSeconds,
  hourlySamples,
  summarizeMonitors,
} from '../src/pages/dashboard-data.js';

test('status counts separate paused monitors from their preserved backend health', () => {
  const counts = summarizeMonitors([
    { status: 'up', enabled: true },
    { status: 'failing', enabled: true },
    { status: 'down', enabled: false },
    { status: 'unknown', enabled: true },
  ]);
  assert.deepEqual(counts, {
    up: 1,
    failing: 1,
    down: 0,
    unknown: 1,
    paused: 1,
    total: 4,
    active: 3,
  });
});

test('analytics range excludes the current incomplete UTC hour', () => {
  const boundary = completedHour(Date.parse('2026-12-03T17:24:07.000Z'));
  assert.deepEqual(coverageWindow(24, boundary), {
    start: '2026-12-02T17:00:00.000Z',
    end: '2026-12-03T17:00:00.000Z',
  });
});

test('chart records preserve observed zero and leave missing latency as a gap', () => {
  const series = hourlySamples(
    [
      {
        hour: '2026-12-03T17:00:00.000Z',
        completed: 4,
        averageResponseMs: 0,
        successPercentage: 0,
      },
      {
        hour: '2026-12-03T19:00:00.000Z',
        completed: 2,
        averageResponseMs: null,
      },
    ],
    '2026-12-03T17:00:00.000Z',
    '2026-12-03T20:00:00.000Z',
  );
  assert.deepEqual(
    series.map((row) => row.averageResponseMs),
    [0, null, null],
  );
  assert.deepEqual(
    series.map((row) => row.completed),
    [4, 0, 2],
  );
  assert.deepEqual(
    series.map((row) => row.successPercentage),
    [0, null, null],
  );
});

test('certificate state distinguishes missing observations from verified validity', () => {
  assert.equal(certificateState({}), 'No observation');
  assert.equal(certificateState({ certificateRemainingSeconds: 0 }), 'Expired');
  assert.equal(
    certificateState({ certificateRemainingSeconds: 200 }),
    'Expiring soon',
  );
  assert.equal(
    certificateState({
      certificateRemainingSeconds: 900000,
      certificateError: 'expired',
    }),
    'Verification failed',
  );
});

test('heartbeat window shows configured interval plus grace', () => {
  assert.equal(
    heartbeatWindowSeconds({ intervalSeconds: 300, graceSeconds: 60 }),
    360,
  );
});
