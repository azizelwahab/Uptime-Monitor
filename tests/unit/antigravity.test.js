const {
  apiArgs,
  createRelay,
  upstreamUrl,
} = require('../../tools/agents/antigravity');

test('pins Antigravity to one approved Gemini model without changing saved settings', () => {
  const args = apiArgs('gemini-3.5-flash-lite', 'Fixture', true);
  const settings = JSON.parse(args[1]);
  expect(settings).toMatchObject({
    modelProvider: 'gemini',
    useG1Credits: false,
    enableTerminalSandbox: true,
    permissions: { allow: ['command(node regression.js)'] },
  });
  expect(() => apiArgs('other-model', 'Fixture')).toThrow('allowlist');
});

test('maps only the selected model and strips caller-supplied query parameters', () => {
  const path =
    '/v1beta/models/generativelanguage.googleapis.com/models/gemini-3.5-flash-lite:streamGenerateContent?key=ignore';
  expect(upstreamUrl('POST', path, 'gemini-3.5-flash-lite')).toBe(
    'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:streamGenerateContent?alt=sse',
  );
  expect(upstreamUrl('GET', path, 'gemini-3.5-flash-lite')).toBeNull();
  expect(upstreamUrl('POST', path, 'gemini-3.1-flash-lite')).toBeNull();
});

test('rejects hosted tools and serves cooldown requests locally', async () => {
  let expiry = 0;
  const fetchUpstream = jest.fn(
    async () =>
      new Response(null, {
        status: 429,
        headers: { 'Retry-After': '30' },
      }),
  );
  const relay = await createRelay({
    key: 'fixture-only',
    model: 'gemini-3.5-flash-lite',
    fetchUpstream,
    cooldown: {
      get: () => expiry,
      set: (value) => {
        expiry = value;
      },
    },
  });
  const url =
    relay.origin + '/v1beta/models/gemini-3.5-flash-lite:generateContent';
  const send = (body, key = relay.token) =>
    fetch(url, {
      method: 'POST',
      headers: { 'x-goog-api-key': key },
      body: JSON.stringify(body),
    });
  try {
    expect((await send({}, 'incorrect')).status).toBe(403);
    expect((await send({ tools: [{ googleSearch: {} }] })).status).toBe(403);
    expect((await send({})).status).toBe(429);
    expect((await send({})).status).toBe(429);
    expect(fetchUpstream).toHaveBeenCalledTimes(1);
    expect(fetchUpstream.mock.calls[0][1].headers['x-goog-api-key']).toBe(
      'fixture-only',
    );
  } finally {
    await relay.close();
  }
});

test('gateway native Gemini paths pin the catalog member by platform and reject Auto', () => {
  const { geminiGatewayPath } = require('../../tools/agents/gateway');
  const kiloModel = 'nvidia/nemotron-3-ultra-550b-a55b:free';
  const googleModel = 'gemini-3.5-flash-lite';
  // Kilo model with explicit platform
  expect(geminiGatewayPath('streamGenerateContent', kiloModel, 'kilo')).toBe(
    '/v1beta/models/kilo%3Anvidia%2Fnemotron-3-ultra-550b-a55b%3Afree:streamGenerateContent?alt=sse',
  );
  // Google model with explicit platform
  expect(
    geminiGatewayPath('streamGenerateContent', googleModel, 'google'),
  ).toBe(
    '/v1beta/models/google%3Agemini-3.5-flash-lite:streamGenerateContent?alt=sse',
  );
  expect(geminiGatewayPath('streamGenerateContent', kiloModel)).toBe(
    '/v1beta/models/kilo%3Anvidia%2Fnemotron-3-ultra-550b-a55b%3Afree:streamGenerateContent?alt=sse',
  );
  expect(() =>
    geminiGatewayPath('streamGenerateContent', googleModel),
  ).toThrow();
  expect(() =>
    geminiGatewayPath('streamGenerateContent', kiloModel, 'google'),
  ).toThrow();
  expect(() => geminiGatewayPath('generateContent', 'auto')).toThrow();
  expect(() => geminiGatewayPath('otherAction', kiloModel)).toThrow();
});
