const { routeResponses } = require('../../tools/agents/codex-free');
const { recover } = require('../../tools/agents/agent-auto');

const signal = new AbortController().signal;
const route = (status, headers) => ({
  send: jest.fn(async () => new Response(null, { status, headers })),
});

test.each([429, 502, 503, 504])(
  'falls back on HTTP %s and honors cooldown',
  async (status) => {
    let time = 15000;
    const first = route(status, { 'Retry-After': '2' });
    const second = route(200);
    const send = routeResponses([first, second], () => time);
    expect(
      (await send('/v1/responses', { store: true }, { signal })).status,
    ).toBe(200);
    expect(first.send.mock.calls[0][1].store).toBe(false);
    time += 1000;
    await send('/v1/responses', {}, { signal });
    expect(first.send).toHaveBeenCalledTimes(1);
    time += 1000;
    await send('/v1/responses', {}, { signal });
    expect(first.send).toHaveBeenCalledTimes(2);
    expect(second.send).toHaveBeenCalledTimes(3);
  },
);

test('honors gateway cooldown left by a separate session', async () => {
  const first = { ...route(200), cooldownUntil: () => 5000 };
  const send = routeResponses([first], () => 1000);
  const response = await send('/v1/responses', {}, { signal });
  expect(response.status).toBe(429);
  expect(response.headers.get('retry-after')).toBe('4');
  expect(first.send).not.toHaveBeenCalled();
});

test('prefers another provider after a temporary gateway error', async () => {
  const first = { ...route(503), provider: 'kilo' };
  const alternate = { ...route(200), provider: 'kilo' };
  const second = { ...route(200), provider: 'google' };
  const send = routeResponses([first, alternate, second]);

  expect((await send('/v1/responses', {}, { signal })).status).toBe(200);
  expect(second.send).toHaveBeenCalledTimes(1);
  expect(alternate.send).not.toHaveBeenCalled();
});

test('one rate limit cools every model at the same provider', async () => {
  let time = 10000;
  const first = { ...route(429, { 'Retry-After': '4' }), provider: 'kilo' };
  const alternate = { ...route(200), provider: 'kilo' };
  const second = { ...route(503), provider: 'google' };
  const send = routeResponses([first, alternate, second], () => time);

  expect((await send('/v1/responses', {}, { signal })).status).toBe(429);
  time += 1000;
  const waiting = await send('/v1/responses', {}, { signal });
  expect(waiting.headers.get('retry-after')).toBe('3');
  expect(first.send).toHaveBeenCalledTimes(1);
  expect(alternate.send).not.toHaveBeenCalled();
  expect(second.send).toHaveBeenCalledTimes(1);
});

test('falls back after an explicit tool incompatibility', async () => {
  const unsupported = {
    send: async () =>
      Response.json(
        { error: { message: 'This model does not support tools' } },
        { status: 400 },
      ),
  };
  const send = routeResponses([unsupported, route(200)]);
  expect(
    (await send('/v1/responses', { tools: [{}] }, { signal })).status,
  ).toBe(200);
});

test('surfaces authorization errors without trying another model', async () => {
  const second = route(200);
  const send = routeResponses([route(401), second]);
  expect((await send('/v1/responses', {}, { signal })).status).toBe(401);
  expect(second.send).not.toHaveBeenCalled();
});

test('records the native session and checkpoints before a free fallback', async () => {
  const checkpoint = jest.fn();
  const free = jest.fn(async () => 1);
  const native = async (prompt, event) => {
    expect(prompt).toBe('Internal native instructions');
    event({ type: 'thread.started', thread_id: 'fixture-session' });
    event({ type: 'turn.failed', error: { code: 'usage_limit_reached' } });
    return 1;
  };
  expect(
    await recover({
      native,
      free,
      checkpoint,
      task: {
        nativePrompt: 'Internal native instructions',
        freePrompt: 'Approved pending work',
      },
    }),
  ).toBe(1);
  expect(checkpoint.mock.calls.map(([state]) => state)).toEqual([
    { sessionId: 'fixture-session', status: 'native-usage-limit' },
    { sessionId: 'fixture-session', status: 'free-pending' },
    { sessionId: 'fixture-session', status: 'free-pending' },
  ]);
  expect(checkpoint.mock.invocationCallOrder[1]).toBeLessThan(
    free.mock.invocationCallOrder[0],
  );
  expect(free.mock.calls[0][0]).toContain('Approved pending work');
  expect(free.mock.calls[0][0]).not.toContain('Internal native instructions');
});

test('a generic 429 does not export work from the native session', async () => {
  const free = jest.fn();
  const native = async (_prompt, event) => {
    event({ type: 'turn.failed', error: { message: 'HTTP 429' } });
    return 1;
  };
  expect(
    await recover({
      native,
      free,
      checkpoint: jest.fn(),
      task: { nativePrompt: 'Native', freePrompt: 'Approved' },
    }),
  ).toBe(1);
  expect(free).not.toHaveBeenCalled();
});

test('Claude cannot report success after a 429 or a failing CLI exit', () => {
  const { isClaudeSuccess } = require('../../tools/agents/claude-client');
  const result = { subtype: 'success', exitCode: 0, result: 'mock result' };
  expect(isClaudeSuccess(result, [])).toBe(true);
  expect(isClaudeSuccess(result, [429])).toBe(false);
  expect(isClaudeSuccess({ ...result, exitCode: 1 }, [])).toBe(false);
});

test('all upstream outages are classified separately from rate limits', async () => {
  const send = routeResponses([route(503)]);
  const result = await send('/v1/responses', {}, { signal });
  expect(result.status).toBe(503);
  expect(result.headers.get('retry-after')).toBe('30');
});

test('a failed or busy prior resume cannot start the same checkpoint twice', async () => {
  const { mkdtemp, rm } = require('node:fs/promises');
  const { join } = require('node:path');
  const { tmpdir } = require('node:os');
  const { withCheckpointLock } = require('../../tools/agents/agent-auto');
  const dir = await mkdtemp(join(tmpdir(), 'checkpoint-lock-test-'));
  const path = join(dir, 'checkpoint.json');
  try {
    await expect(
      withCheckpointLock(path, async () => {
        await expect(withCheckpointLock(path, () => {})).rejects.toThrow(
          'already locked',
        );
        throw new Error('interrupted job');
      }),
    ).rejects.toThrow('interrupted job');
    await expect(withCheckpointLock(path, () => 'resumed')).resolves.toBe(
      'resumed',
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
