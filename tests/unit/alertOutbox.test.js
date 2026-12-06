const {
  createAlertOutboxRepository,
} = require('../../src/repositories/alertOutbox');
const { incidentAlertJobId } = require('../../src/utils/checkId');

const userId = '11111111-1111-4111-8111-111111111111';
const incidentId = '22222222-2222-4222-8222-222222222222';
const monitorId = '33333333-3333-4333-8333-333333333333';
const channelId = '44444444-4444-4444-8444-444444444444';
const input = { userId, incidentId, event: 'failure' };
const source = {
  incident_id: incidentId,
  monitor_id: monitorId,
  name: 'Fixture',
  url: 'https://user:password@example.test/path?token=private#fragment',
  opened_at: new Date('2026-01-01T00:00:00Z'),
  resolved_at: null,
  failure_reason: 'http_status',
};

const repo = createAlertOutboxRepository();

test('uses trusted source metadata, strips URL credentials and ignores arbitrary payload', async () => {
  const db = {
    query: jest
      .fn()
      .mockResolvedValueOnce({ rows: [source] })
      .mockResolvedValueOnce({ rows: [{ intent_id: 'inserted' }] }),
  };
  await repo.insertIntent(db, {
    ...input,
    payload: { signingSecret: 'fake-secret' },
  });
  const params = db.query.mock.calls[1][1];
  expect(params.slice(0, 7)).toEqual([
    incidentAlertJobId(incidentId, userId, 'failure'),
    userId,
    monitorId,
    incidentId,
    null,
    null,
    'failure',
  ]);
  expect(JSON.parse(params[7])).toEqual({
    name: 'Fixture',
    target: 'https://example.test/path',
    event: 'failure',
    monitorId,
    incidentId,
    openedAt: source.opened_at.toISOString(),
    resolvedAt: null,
    failure: 'http_status',
  });
});

test('duplicate insert explicitly returns null when RETURNING has no rows', async () => {
  const db = {
    query: jest
      .fn()
      .mockResolvedValueOnce({ rows: [source] })
      .mockResolvedValueOnce({ rows: [] }),
  };
  await expect(repo.insertIntent(db, input)).resolves.toBeNull();
  expect(db.query).toHaveBeenCalledTimes(2);
});

test('rejects missing source or unauthorized recipient without inserting', async () => {
  const db = { query: jest.fn().mockResolvedValue({ rows: [] }) };
  await expect(
    repo.insertIntent(db, { ...input, channelId, channelRevision: 1 }),
  ).rejects.toThrow('Alert intent source or recipient is invalid');
  expect(db.query).toHaveBeenCalledTimes(1);
});

test.each([
  { event: 'invalid' },
  { incidentId: 'bad' },
  { channelRevision: 1 },
  { channelId, channelRevision: 0 },
  { channelId },
])('invalid input is rejected before database access: %j', async (patch) => {
  const db = { query: jest.fn() };
  await expect(repo.insertIntent(db, { ...input, ...patch })).rejects.toThrow(
    TypeError,
  );
  expect(db.query).not.toHaveBeenCalled();
});

test.each([
  { limit: 0 },
  { limit: 101 },
  { leaseSeconds: 0 },
  { leaseSeconds: 301 },
])('invalid claim bounds are rejected: %j', async (options) => {
  const db = { query: jest.fn() };
  await expect(repo.claimIntents(db, options)).rejects.toThrow(TypeError);
  expect(db.query).not.toHaveBeenCalled();
});

test('a stale token returning zero rows is not treated as a successful dispatch', async () => {
  const db = { query: jest.fn().mockResolvedValue({ rowCount: 0 }) };
  await expect(repo.markDispatched(db, 'intent', channelId)).resolves.toBe(
    false,
  );
  expect(db.query.mock.calls[0][1]).toEqual(['intent', channelId]);
});
