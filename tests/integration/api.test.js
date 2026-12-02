const request = require('supertest');
const { createApp } = require('../../src/app');

test('liveness works without contacting services', async () => {
  const checkReadiness = jest.fn();
  await request(createApp({ checkReadiness }))
    .get('/health/live')
    .expect(200, { status: 'ok' });
  expect(checkReadiness).not.toHaveBeenCalled();
});

test('readiness returns success when dependencies respond', async () => {
  await request(createApp({ checkReadiness: async () => {} }))
    .get('/health/ready')
    .expect(200, { status: 'ready' });
});

test('readiness returns 503 without leaking connection errors', async () => {
  const checkReadiness = async () => {
    throw new Error('Sensitive connection details');
  };
  await request(createApp({ checkReadiness }))
    .get('/health/ready')
    .expect(503, { status: 'unavailable' });
});
