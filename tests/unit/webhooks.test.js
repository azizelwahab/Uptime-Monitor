const http = require('node:http');
const https = require('node:https');
const { EventEmitter } = require('node:events');
const { createHmac } = require('node:crypto');
const { safeRequest, safeWebhookRequest } = require('../../src/utils/ssrf');
const { createWebhookProcessor } = require('../../src/workers/webhooks');

afterEach(() => jest.restoreAllMocks());

const opts = { body: '{}', headers: { 'X-Uptime-Signature': 'fixture' } };
const channel = {
  destination: 'https://8.8.8.8/hook',
  signing_secret: 'fixture key',
};
const job = {
  id: 'stable-event',
  data: {
    monitorId: 'm',
    incidentId: 'i',
    event: 'failure',
    openedAt: '2026-12-03T00:00:00.000Z',
  },
};

test('signs raw bytes and fails verification with any changed body or timestamp', async () => {
  const send = jest.fn(async () => ({ statusCode: 204 }));
  await createWebhookProcessor(send, () => 1796256000000)(job, channel);
  const [, { body, headers }] = send.mock.calls[0];
  const timestamp = headers['X-Uptime-Timestamp'];
  const mac = (time, raw) =>
    'v1=' +
    createHmac('sha256', channel.signing_secret)
      .update(time + '.' + raw)
      .digest('hex');
  expect(JSON.parse(body)).toMatchObject({
    eventId: job.id,
    incidentId: 'i',
    event: 'failure',
  });
  expect(headers['X-Uptime-Signature']).toBe(mac(timestamp, body));
  expect(headers['X-Uptime-Signature']).not.toBe(mac(timestamp, body + ' '));
  expect(headers['X-Uptime-Signature']).not.toBe(
    mac(String(Number(timestamp) + 1), body),
  );
});

test.each([
  [429, 'Error'],
  [503, 'Error'],
  [301, 'UnrecoverableError'],
  [400, 'UnrecoverableError'],
])('classifies webhook response %s as %s', async (statusCode, name) => {
  await expect(
    createWebhookProcessor(async () => ({ statusCode }))(job, channel),
  ).rejects.toMatchObject({ name });
});

test('renews the delivery timestamp on retry while preserving the event body', async () => {
  const send = jest
    .fn()
    .mockResolvedValueOnce({ statusCode: 503 })
    .mockResolvedValueOnce({ statusCode: 204 });
  let now = 1000;
  const deliver = createWebhookProcessor(send, () => now);
  await expect(deliver(job, channel)).rejects.toThrow('Temporary');
  now = 2000;
  await deliver(job, channel);
  const times = send.mock.calls.map(
    ([, options]) => options.headers['X-Uptime-Timestamp'],
  );
  expect(times).toEqual(['1', '2']);
  expect(send.mock.calls[0][1].body).toBe(send.mock.calls[1][1].body);
});

test('real request rejects unsafe webhook targets and enforces a DNS deadline', async () => {
  await expect(
    safeWebhookRequest('http://127.0.0.1/', opts),
  ).rejects.toMatchObject({ code: 'UNSAFE_TARGET' });
  await expect(
    safeWebhookRequest('http://8.8.8.8/', { ...opts, body: 'x'.repeat(8193) }),
  ).rejects.toMatchObject({ code: 'UNSAFE_TARGET' });
  await expect(
    safeWebhookRequest('http://target.test/', {
      ...opts,
      timeoutMs: 30,
      lookup: () => {},
    }),
  ).rejects.toMatchObject({ code: 'ABORT_ERR' });
});

test('webhook transport does not follow redirects or forward any signed headers', async () => {
  const spy = jest
    .spyOn(http, 'request')
    .mockImplementation((_url, _options, callback) => {
      const request = new EventEmitter();
      request.end = () =>
        callback({
          statusCode: 302,
          headers: { location: 'http://127.0.0.1/' },
          destroy() {},
        });
      return request;
    });
  await expect(safeWebhookRequest('http://8.8.8.8/', opts)).resolves.toEqual({
    statusCode: 302,
  });
  expect(spy).toHaveBeenCalledTimes(1);
});

test('only authorized TLS sockets report certificate expiration', async () => {
  let authorized = true;
  const expiry = new Date('2029-01-01T00:00:00Z');
  jest.spyOn(https, 'request').mockImplementation((_url, options, callback) => {
    expect(options.rejectUnauthorized).toBe(true);
    const request = new EventEmitter();
    request.end = () =>
      callback({
        statusCode: 200,
        headers: {},
        socket: {
          authorized,
          getPeerCertificate: () => ({ valid_to: expiry.toUTCString() }),
        },
        destroy() {},
      });
    return request;
  });
  await expect(safeRequest('https://8.8.8.8/')).resolves.toEqual({
    statusCode: 200,
    certificate: { expiresAt: expiry, host: '8.8.8.8' },
  });
  authorized = false;
  await expect(safeRequest('https://8.8.8.8/')).resolves.toEqual({
    statusCode: 200,
  });
});
