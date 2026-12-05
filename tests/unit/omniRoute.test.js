const {
  createOmniRoute,
  model,
  origin,
} = require('../../tools/agents/omniroute');
const { routeResponses } = require('../../tools/agents/codex-free');

test('rewrites client routing to the exact OpenRouter free route', async () => {
  const fetchLocal = jest.fn(async () => new Response('{}'));
  const gateway = createOmniRoute({ key: 'synthetic-local-token', fetchLocal });
  await gateway.send('/v1/responses', {
    model: 'unapproved',
    models: ['unapproved'],
    provider: { allow_fallbacks: true },
    extra_body: { model: 'unapproved' },
    input: 'test',
  });
  const [url, request] = fetchLocal.mock.calls[0];
  expect(url).toBe(origin + '/v1/responses');
  expect(request.redirect).toBe('error');
  expect(JSON.parse(request.body)).toEqual({ input: 'test', model });
  await gateway.sendGemini('streamGenerateContent', {
    model: 'unapproved',
    contents: [],
  });
  expect(fetchLocal.mock.calls[1][0]).toBe(
    origin +
      '/v1beta/models/' +
      encodeURIComponent(model) +
      ':streamGenerateContent?alt=sse',
  );
  expect(JSON.parse(fetchLocal.mock.calls[1][1].body)).toEqual({
    contents: [],
  });
  expect(() => gateway.send('/v1/chat/completions', {})).toThrow('Unsupported');
  expect(() => gateway.sendGemini('deleteModel', {})).toThrow('Unsupported');
});

test('gateway fallback is limited to eligible failures and honors OmniRoute cooldown', async () => {
  const primary = {
    provider: 'primary-free',
    send: jest.fn(async () => new Response(null, { status: 503 })),
  };
  const fetchLocal = jest.fn(
    async () =>
      new Response(null, { status: 429, headers: { 'Retry-After': '10' } }),
  );
  let clock = 100;
  const alternate = createOmniRoute({
    key: 'synthetic-local-token',
    fetchLocal,
    now: () => clock,
  });
  const dispatch = routeResponses([primary, alternate], () => clock);
  const options = { signal: new AbortController().signal };
  await dispatch('/v1/responses', {}, options);
  expect(fetchLocal).toHaveBeenCalledTimes(1);
  await dispatch('/v1/responses', {}, options);
  expect(fetchLocal).toHaveBeenCalledTimes(1);
  clock += 31000;
  primary.send.mockResolvedValue(new Response(null, { status: 401 }));
  expect((await dispatch('/v1/responses', {}, options)).status).toBe(401);
  expect(fetchLocal).toHaveBeenCalledTimes(1);
});
