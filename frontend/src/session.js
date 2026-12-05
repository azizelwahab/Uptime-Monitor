export class ApiError extends Error {
  constructor(message, status = 0, code = 'NETWORK_ERROR') {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

function requireTokens(value) {
  if (
    typeof value?.accessToken !== 'string' ||
    !value.accessToken ||
    typeof value?.refreshToken !== 'string' ||
    !value.refreshToken
  ) {
    throw new ApiError(
      'The server returned an invalid session.',
      0,
      'INVALID_SESSION',
    );
  }
  return { accessToken: value.accessToken, refreshToken: value.refreshToken };
}

export function createSession(fetcher = fetch) {
  let active;
  let revision = 0;
  let snapshot = { user: null, revision, notice: null };
  const listeners = new Set();

  function publish(user, notice = null) {
    snapshot = { user, revision, notice };
    listeners.forEach((listener) => listener());
  }

  function expire(session) {
    if (active !== session) return;
    active = undefined;
    revision++;
    session.controller.abort();
    publish(null, 'Your session ended. Please sign in again.');
  }

  async function request(path, { method = 'GET', body, token, signal } = {}) {
    if (
      !/^\/[a-z]/.test(path) ||
      path.includes('\\') ||
      path.includes('#') ||
      path
        .split('?')[0]
        .split('/')
        .some((segment) => segment === '..' || /%2e|%2f|%5c/i.test(segment))
    ) {
      throw new ApiError('Invalid API path.', 0, 'INVALID_PATH');
    }
    let response;
    try {
      response = await fetcher('/api/v1' + path, {
        method,
        signal,
        redirect: 'error',
        cache: 'no-store',
        credentials: 'omit',
        headers: {
          Accept: 'application/json',
          ...(token && { Authorization: 'Bearer ' + token }),
          ...(body !== undefined && { 'Content-Type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch (error) {
      if (signal?.aborted) throw signal.reason ?? error;
      throw new ApiError(
        'Could not reach the server. Check your connection and try again.',
      );
    }

    if (response.status === 204) return undefined;
    const data = await response.json().catch(() => null);
    if (!response.ok) {
      throw new ApiError(
        data?.error?.message || 'The server could not complete the request.',
        response.status,
        data?.error?.code || 'REQUEST_FAILED',
      );
    }
    if (data === null)
      throw new ApiError('The server returned an invalid response.');
    return data;
  }

  function revoke(token) {
    return request('/auth/logout', {
      method: 'POST',
      body: { refreshToken: token },
      signal: AbortSignal.timeout(10000),
    });
  }

  async function login(credentials) {
    if (active) throw new ApiError('Sign out before starting another session.');
    const thisRevision = ++revision;
    const tokens = requireTokens(
      await request('/auth/login', { method: 'POST', body: credentials }),
    );
    try {
      const { user } = await request('/auth/me', { token: tokens.accessToken });
      if (thisRevision !== revision || !user?.id)
        throw new ApiError('Sign-in could not be completed.');
      active = { tokens, controller: new AbortController(), pending: null };
      publish(user);
      return user;
    } catch (error) {
      void revoke(tokens.refreshToken).catch(() => {});
      throw error;
    }
  }

  function refresh(session, usedToken) {
    if (active !== session) throw new ApiError('Please sign in again.', 401);
    if (session.tokens.accessToken !== usedToken) return Promise.resolve();
    if (!session.pending) {
      session.pending = request('/auth/refresh', {
        method: 'POST',
        body: { refreshToken: session.tokens.refreshToken },
        signal: AbortSignal.timeout(15000),
      })
        .then((value) => {
          session.tokens = requireTokens(value);
        })
        .catch((error) => {
          expire(session);
          throw error;
        })
        .finally(() => {
          session.pending = null;
        });
    }
    return session.pending;
  }

  async function api(path, options = {}) {
    const session = active;
    if (!session) throw new ApiError('Please sign in.', 401);
    const token = session.tokens.accessToken;
    const signal = options.signal
      ? AbortSignal.any([options.signal, session.controller.signal])
      : session.controller.signal;
    try {
      const response = await request(path, { ...options, token, signal });
      signal.throwIfAborted();
      return response;
    } catch (error) {
      if (
        error.status !== 401 ||
        error.code !== 'INVALID_ACCESS_TOKEN' ||
        signal.aborted
      )
        throw error;
      await refresh(session, token);
      signal.throwIfAborted();
      const retryToken = session.tokens.accessToken;
      try {
        const response = await request(path, {
          ...options,
          token: retryToken,
          signal,
        });
        signal.throwIfAborted();
        return response;
      } catch (retryError) {
        if (
          retryError.status === 401 &&
          retryError.code === 'INVALID_ACCESS_TOKEN' &&
          retryToken === session.tokens.accessToken
        )
          expire(session);
        throw retryError;
      }
    }
  }

  async function logout() {
    const session = active;
    active = undefined;
    const logoutRevision = ++revision;
    session?.controller.abort();
    publish(null);
    if (!session) return;
    try {
      // An already-sent rotation may produce a newer token after local logout.
      await session.pending?.catch(() => {});
      await revoke(session.tokens.refreshToken);
    } catch {
      if (revision === logoutRevision) {
        publish(
          null,
          'Signed out on this device. The server could not confirm session revocation.',
        );
      }
    }
  }

  return {
    api,
    login,
    logout,
    register: (body) => request('/auth/register', { method: 'POST', body }),
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
