const {
  scheduledCheckId,
  incidentAlertJobId,
} = require('../../src/utils/checkId');

test.each([undefined, null, 1, '   '])(
  'rejects an invalid occurrence ID %j',
  (id) => {
    expect(() => scheduledCheckId('monitor', id)).toThrow(TypeError);
  },
);

test('rejects a missing alert channel and unknown event', () => {
  expect(() => incidentAlertJobId('incident', undefined, 'failure')).toThrow(
    TypeError,
  );
  expect(() => incidentAlertJobId('incident', 'channel', 'unknown')).toThrow(
    TypeError,
  );
});

test('a scheduled occurrence has one check ID across retries', () => {
  const job = { id: 'repeat:monitor-a:1700000000000', attemptsMade: 0 };
  const first = scheduledCheckId('monitor-a', job.id);
  job.attemptsMade += 1;
  expect(scheduledCheckId('monitor-a', job.id)).toBe(first);
  expect(
    scheduledCheckId('monitor-a', 'repeat:monitor-a:1700000001000'),
  ).not.toBe(first);
  expect(scheduledCheckId('monitor-b', job.id)).not.toBe(first);
  expect(first).toMatch(/^[a-f0-9]{64}$/);
});

test('incident alert IDs deduplicate by incident, channel and event', () => {
  const id = incidentAlertJobId('incident', 'channel', 'failure');
  expect(incidentAlertJobId('incident', 'channel', 'failure')).toBe(id);
  expect(incidentAlertJobId('incident', 'channel', 'recovery')).not.toBe(id);
  expect(incidentAlertJobId('incident', 'other', 'failure')).not.toBe(id);
  expect(incidentAlertJobId('other', 'channel', 'failure')).not.toBe(id);
  expect(id).toMatch(/^[a-f0-9]{64}$/);
});
