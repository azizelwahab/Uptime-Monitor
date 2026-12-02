const http = require('node:http');
const https = require('node:https');
const { once, EventEmitter } = require('node:events');
const { promisify } = require('node:util');
const {
  isPublicAddress,
  parseTarget,
  publicLookup,
  safeRequest,
} = require('../../src/utils/ssrf');

afterEach(() => jest.restoreAllMocks());

test.each([
  '127.0.0.1',
  '0.0.0.0',
  '10.3.1.2',
  '172.31.0.1',
  '192.168.1.1',
  '169.254.169.254',
  '100.100.100.200',
  '192.0.0.9',
  '192.0.2.2',
  '192.88.99.1',
  '198.18.0.1',
  '198.51.100.1',
  '203.0.113.1',
  '224.0.0.1',
  '240.0.0.1',
  '255.255.255.255',
  '::',
  '::1',
  '::ffff:127.0.0.1',
  '::ffff:8.8.8.8',
  'fd00:ec2::254',
  'fe80::1',
  'fe80::1%eth0',
  'ff02::1',
  '2002:808:808::1',
  '2001:0:4136:e378::1',
  '2001:db8::1',
  '3fff::1',
  '64:ff9b::808:808',
  'invalid',
])('blocks %s', (address) => expect(isPublicAddress(address)).toBe(false));

test.each(['8.8.8.8', '2606:4700::1111'])(
  'recognizes public IP %s',
  (address) => {
    expect(isPublicAddress(address)).toBe(true);
  },
);

test.each([
  'file:///etc/hosts',
  'ftp://public.test',
  'http://user:pass@public.test',
  'http://LOCALHOST.',
  'http://foo.localhost',
  'http://2130706433',
  'http://0177.0.0.1',
  'http://0x7f000001',
  'http://[::ffff:7f00:1]',
])('rejects unsafe URL %s', (url) => expect(() => parseTarget(url)).toThrow());

const publicRecord = { address: '8.8.8.8', family: 4 };
const privateRecord = { address: '::1', family: 6 };
const resolveWith = (...records) =>
  jest.fn((_hostname, _options, callback) => callback(null, records));

test('rejects mixed DNS answers even if the socket asks for IPv4 only', async () => {
  const resolve = resolveWith(publicRecord, privateRecord);
  await expect(
    promisify(publicLookup(resolve))('target.test', { family: 4 }),
  ).rejects.toThrow('non-public');
  expect(resolve).toHaveBeenCalledWith(
    'target.test',
    { all: true },
    expect.any(Function),
  );
});

test('supports the socket lookup all-addresses form', async () => {
  await expect(
    promisify(publicLookup(resolveWith(publicRecord)))('target.test', {
      all: true,
    }),
  ).resolves.toEqual([publicRecord]);
});

test('the real HTTP transport rejects a private connection-time answer before any socket reaches it', async () => {
  const listener = jest.fn();
  const server = http.createServer(listener).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const resolve = jest
    .fn()
    .mockImplementationOnce((_hostname, _options, callback) =>
      callback(null, [publicRecord]),
    )
    .mockImplementationOnce((_hostname, _options, callback) =>
      callback(null, [{ address: '127.0.0.1', family: 4 }]),
    );
  try {
    await promisify(publicLookup(resolve))('target.test', { all: true });
    await expect(
      safeRequest('http://target.test:' + server.address().port, {
        lookup: resolve,
      }),
    ).rejects.toThrow('non-public');
    expect(resolve).toHaveBeenCalledTimes(2);
    expect(listener).not.toHaveBeenCalled();
  } finally {
    await new Promise((done) => server.close(done));
  }
});

function mockRedirect(location) {
  return jest
    .spyOn(http, 'request')
    .mockImplementation((url, options, callback) => {
      const request = new EventEmitter();
      request.end = () =>
        options.lookup(url.hostname, { all: true }, (error) => {
          if (error) request.emit('error', error);
          else
            callback({ statusCode: 302, headers: { location }, destroy() {} });
        });
      return request;
    });
}

test('rejects a redirect to a private literal before creating its request', async () => {
  const transport = mockRedirect('http://169.254.169.254/');
  await expect(
    safeRequest('http://target.test', { lookup: resolveWith(publicRecord) }),
  ).rejects.toThrow('Non-public');
  expect(transport).toHaveBeenCalledTimes(1);
});

test('validates the next hostname at connection time after a redirect', async () => {
  mockRedirect('//other.test/');
  const lookup = jest.fn((host, _options, callback) =>
    callback(null, [host === 'target.test' ? publicRecord : privateRecord]),
  );
  await expect(safeRequest('http://target.test', { lookup })).rejects.toThrow(
    'non-public',
  );
  expect(lookup.mock.calls.map(([host]) => host)).toEqual([
    'target.test',
    'other.test',
  ]);
});

test('stops following a redirect loop', async () => {
  const transport = mockRedirect('/again');
  await expect(
    safeRequest('http://target.test', { lookup: resolveWith(publicRecord) }),
  ).rejects.toThrow('Too many redirects');
  expect(transport).toHaveBeenCalledTimes(6);
  expect(
    new Set(transport.mock.calls.map(([, options]) => options.signal)).size,
  ).toBe(1);
});

test('requires TLS certificate validation and rejects HTTPS downgrades', async () => {
  const secure = jest
    .spyOn(https, 'request')
    .mockImplementation((_url, _options, callback) => {
      const request = new EventEmitter();
      request.end = () =>
        callback({
          statusCode: 302,
          headers: { location: 'http://other.test' },
          destroy() {},
        });
      return request;
    });
  const cleartext = jest.spyOn(http, 'request');
  await expect(safeRequest('https://target.test')).rejects.toThrow(
    'preserve TLS',
  );
  expect(secure).toHaveBeenCalledWith(
    expect.any(URL),
    expect.objectContaining({
      rejectUnauthorized: true,
      minVersion: 'TLSv1.2',
    }),
    expect.any(Function),
  );
  expect(cleartext).not.toHaveBeenCalled();
});

test('aborts a request while DNS is pending', async () => {
  await expect(
    safeRequest('http://target.test', {
      timeoutMs: 30,
      lookup: jest.fn(),
    }),
  ).rejects.toMatchObject({ code: 'ABORT_ERR' });
});

test.each([[null], [[null]], [[{ address: '010.0.0.1', family: 4 }]]])(
  'rejects malformed DNS response %j',
  async (records) => {
    const lookup = (_host, _options, cb) => cb(null, records);
    await expect(
      promisify(publicLookup(lookup))('target.test', { all: true }),
    ).rejects.toThrow('invalid destination');
  },
);

test('limits real HTTP headers and closes an unbounded response body', async () => {
  const server = http
    .createServer((request, response) => {
      if (request.url === '/oversized') {
        response.setHeader('X-Oversized', 'a'.repeat(17 * 1024));
        response.end();
      } else {
        response.write('start of an unbounded response');
      }
    })
    .listen(0, '127.0.0.1');
  await once(server, 'listening');
  const request = http.request;
  // Substitute the local fixture address only after the real policy lookup runs.
  jest.spyOn(http, 'request').mockImplementation((url, options, callback) =>
    request(
      url,
      {
        ...options,
        lookup(hostname, lookupOptions, done) {
          options.lookup(hostname, lookupOptions, (error) => {
            if (error) return done(error);
            if (lookupOptions.all)
              return done(null, [{ address: '127.0.0.1', family: 4 }]);
            return done(null, '127.0.0.1', 4);
          });
        },
      },
      callback,
    ),
  );
  const target = 'http://target.test:' + server.address().port;
  const options = { lookup: resolveWith(publicRecord), timeoutMs: 1000 };
  try {
    const closed = once(server, 'connection').then(([socket]) =>
      once(socket, 'close'),
    );
    await expect(safeRequest(target, options)).resolves.toEqual({
      statusCode: 200,
    });
    await closed;
    await expect(
      safeRequest(target + '/oversized', options),
    ).rejects.toMatchObject({ code: 'HPE_HEADER_OVERFLOW' });
  } finally {
    await new Promise((done) => server.close(done));
  }
});
