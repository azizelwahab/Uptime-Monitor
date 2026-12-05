import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createSession } from '../src/session.js';

const tokens = (suffix) => ({
  accessToken: 'access-' + suffix,
  refreshToken: 'refresh-' + suffix,
});
const unauthorized = () =>
  Response.json(
    {
      error: { code: 'INVALID_ACCESS_TOKEN', message: 'Invalid access token' },
    },
    { status: 401 },
  );
const tick = () => new Promise((resolve) => setImmediate(resolve));
const deferred = () => {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

function fixture(
  onRoute = () => {
    throw new Error('Unexpected route');
  },
) {
  const calls = [];
  const session = createSession(async (url, options) => {
    const path = url.replace('/api/v1', '');
    const body =
      options.body === undefined ? undefined : JSON.parse(options.body);
    const bearer = options.headers.Authorization;
    calls.push({ path, body, bearer, options });
    if (path === '/auth/login') return Response.json(tokens(body.email));
    if (path === '/auth/me')
      return Response.json({
        user: {
          id: bearer.replace('Bearer access-', ''),
          email: 'fixture@example.test',
        },
      });
    return onRoute(path, bearer, body);
  });
  return { session, calls };
}

test('registration and login post same-origin credentials, then fetch the profile', async () => {
  const { session, calls } = fixture(() =>
    Response.json({ user: { id: 'a' } }, { status: 201 }),
  );
  await session.register({ email: 'a', password: 'example password' });
  await session.login({ email: 'a', password: 'example password' });
  assert.equal(session.getSnapshot().user.id, 'a');
  assert.deepEqual(
    calls.map(({ path }) => path),
    ['/auth/register', '/auth/login', '/auth/me'],
  );
  assert.equal(calls[0].options.credentials, 'omit');
  assert.equal(calls[0].options.redirect, 'error');
  assert.equal(calls[2].bearer, 'Bearer access-a');
});

test('authentication errors preserve the server message and never publish a session', async () => {
  const session = createSession(async () =>
    Response.json(
      {
        error: {
          code: 'INVALID_CREDENTIALS',
          message: 'Invalid email or password',
        },
      },
      { status: 401 },
    ),
  );
  await assert.rejects(session.login({}), {
    code: 'INVALID_CREDENTIALS',
    message: 'Invalid email or password',
  });
  assert.equal(session.getSnapshot().user, null);
  await assert.rejects(session.api('/monitors'), { status: 401 });
});

test('concurrent expiration uses exactly one refresh rotation', async () => {
  const stage = deferred();
  const { session, calls } = fixture((path, bearer) => {
    if (path === '/auth/refresh') return stage.promise;
    return bearer === 'Bearer access-a'
      ? unauthorized()
      : Response.json({ monitors: [] });
  });
  await session.login({ email: 'a' });
  const first = session.api('/monitors');
  const second = session.api('/monitors');
  await tick();
  assert.equal(calls.filter(({ path }) => path === '/auth/refresh').length, 1);
  stage.resolve(Response.json(tokens('rotated')));
  assert.deepEqual(await Promise.all([first, second]), [
    { monitors: [] },
    { monitors: [] },
  ]);
  assert.equal(calls.filter(({ path }) => path === '/auth/refresh').length, 1);
});

test('late 401 uses the already-rotated access token', async () => {
  const delay = deferred();
  const { session, calls } = fixture((path, bearer) => {
    if (path === '/auth/refresh') return Response.json(tokens('rotated'));
    if (bearer === 'Bearer access-rotated') return Response.json({ ok: true });
    return path === '/slow' ? delay.promise : unauthorized();
  });
  await session.login({ email: 'a' });
  const slow = session.api('/slow');
  await session.api('/fast');
  delay.resolve(unauthorized());
  assert.deepEqual(await slow, { ok: true });
  assert.equal(calls.filter(({ path }) => path === '/auth/refresh').length, 1);
});

test('logout during refresh clears the local session and revokes the newest token', async () => {
  const rotate = deferred();
  const { session, calls } = fixture((path) => {
    if (path === '/auth/refresh') return rotate.promise;
    if (path === '/auth/logout') return new Response(null, { status: 204 });
    return unauthorized();
  });
  await session.login({ email: 'a' });
  const pending = assert.rejects(session.api('/monitors'));
  await tick();
  const logout = session.logout();
  assert.equal(session.getSnapshot().user, null);
  await session.login({ email: 'b' });
  rotate.resolve(Response.json(tokens('rotated')));
  await Promise.all([pending, logout]);
  assert.deepEqual(calls.find(({ path }) => path === '/auth/logout').body, {
    refreshToken: 'refresh-rotated',
  });
  assert.equal(session.getSnapshot().user.id, 'b');
});

test('failed refresh clears the session and does not try replaying the refresh token', async () => {
  const { session, calls } = fixture((path) => {
    if (path === '/auth/refresh')
      return Response.json(
        { error: { message: 'Invalid session' } },
        { status: 401 },
      );
    return unauthorized();
  });
  await session.login({ email: 'a' });
  await assert.rejects(session.api('/monitors'));
  assert.equal(session.getSnapshot().user, null);
  assert.match(session.getSnapshot().notice, /sign in/);
  await assert.rejects(session.api('/monitors'));
  assert.equal(calls.filter(({ path }) => path === '/auth/refresh').length, 1);
});

test('a pending former-tenant request cannot publish data after account switch', async () => {
  const old = deferred();
  const { session } = fixture((path, bearer) => {
    if (path === '/auth/logout') return new Response(null, { status: 204 });
    if (bearer === 'Bearer access-a') return old.promise;
    return Response.json({ tenant: 'b' });
  });
  await session.login({ email: 'a' });
  const firstRevision = session.getSnapshot().revision;
  const pending = assert.rejects(session.api('/monitors'));
  await session.logout();
  await session.login({ email: 'b' });
  old.resolve(Response.json({ tenant: 'a' }));
  await pending;
  assert.ok(session.getSnapshot().revision > firstRevision);
  assert.deepEqual(await session.api('/monitors'), { tenant: 'b' });
});

test('transport errors show retryable feedback, and an unsafe destination is rejected', async () => {
  const { session, calls } = fixture(() => {
    throw new Error('opaque private network failure');
  });
  await session.login({ email: 'a' });
  await assert.rejects(session.api('/monitors'), { code: 'NETWORK_ERROR' });
  await assert.rejects(session.api('//elsewhere.test'), {
    code: 'INVALID_PATH',
  });
  await assert.rejects(session.api('/monitors/%2e%2e/secret'), {
    code: 'INVALID_PATH',
  });
  assert.equal(calls.length, 3);
  assert.equal(session.getSnapshot().user.id, 'a');
});
