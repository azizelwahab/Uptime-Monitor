const { probeHttp } = require('../../src/services/checks');
const monitor = {
  url: 'https://8.8.8.8/',
  expected_status: 204,
  timeout_ms: 75,
};

test('records successful status and monotonic duration', async () => {
  const request = jest.fn(async () => ({ statusCode: 204 }));
  const result = await probeHttp(monitor, request);
  expect(result).toMatchObject({
    success: true,
    statusCode: 204,
    failure: null,
    durationMs: expect.any(Number),
  });
  expect(request).toHaveBeenCalledWith(monitor.url, { timeoutMs: 75 });
});
test('classifies an unexpected status', async () => {
  expect(
    await probeHttp(monitor, async () => ({ statusCode: 503 })),
  ).toMatchObject({ success: false, failure: 'http_status', statusCode: 503 });
});
test.each([
  ['ENOTFOUND', 'dns'],
  ['EAI_AGAIN', 'dns'],
  ['ABORT_ERR', 'timeout'],
  ['ERR_TLS_CERT_ALTNAME_INVALID', 'tls'],
  ['ECONNRESET', 'network'],
])('classifies %s as %s', async (code, failure) => {
  const result = await probeHttp(monitor, async () => {
    throw Object.assign(new Error('confidential'), { code });
  });
  expect(result).toMatchObject({ success: false, failure, statusCode: null });
  expect(JSON.stringify(result)).not.toContain('confidential');
});
test('uses the actual SSRF boundary', async () => {
  expect(
    await probeHttp({ ...monitor, url: 'http://127.0.0.1/' }),
  ).toMatchObject({ success: false, failure: 'ssrf' });
});
