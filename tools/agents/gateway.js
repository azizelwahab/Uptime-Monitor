const { openSync, readSync, closeSync } = require('node:fs');
const { DatabaseSync } = require('node:sqlite');
const { join } = require('node:path');
const { createServer } = require('node:http');
const { randomBytes, randomUUID } = require('node:crypto');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { catalog, isApprovedModel, assertGoogleBinding } = require('./routes');

function retryDelay(header, now = Date.now()) {
  const milliseconds =
    header && /^\d+$/.test(header)
      ? Number(header) * 1000
      : header && Date.parse(header) - now;
  return Number.isFinite(milliseconds) && milliseconds > 0
    ? milliseconds
    : 30000;
}

function geminiGatewayPath(action, model, platform = 'kilo') {
  if (
    !['generateContent', 'streamGenerateContent', 'countTokens'].includes(
      action,
    ) ||
    !isApprovedModel(platform, model)
  ) {
    throw new Error('Unsupported Gemini operation or model');
  }
  const qualified = encodeURIComponent(platform + ':' + model);
  const query = action === 'streamGenerateContent' ? '?alt=sse' : '';
  return '/v1beta/models/' + qualified + ':' + action + query;
}

function assertGatewayVersion() {
  const archive = join(
    process.env.LOCALAPPDATA,
    'Programs/freellmapi-desktop/resources/app.asar',
  );
  const fd = openSync(archive, 'r');
  try {
    const prefix = Buffer.alloc(16);
    readSync(fd, prefix, 0, prefix.length, 0);
    const length = prefix.readUInt32LE(12);
    if (!length || length > 8 * 1024 * 1024)
      throw new Error('Invalid FreeLLMAPI archive');
    const header = Buffer.alloc(length);
    readSync(fd, header, 0, length, 16);
    const entry = JSON.parse(header).files['package.json'];
    const manifest = Buffer.alloc(entry.size);
    readSync(
      fd,
      manifest,
      0,
      entry.size,
      8 + prefix.readUInt32LE(4) + Number(entry.offset),
    );
    if (JSON.parse(manifest).version !== '0.16.60')
      throw new Error(
        'Reverify provider-qualified routing for this FreeLLMAPI version',
      );
  } finally {
    closeSync(fd);
  }
}

function createGateway(config) {
  assertGatewayVersion();
  const gateway = new URL(config.gateway);
  if (
    gateway.protocol !== 'http:' ||
    gateway.hostname !== '127.0.0.1' ||
    gateway.username ||
    gateway.password ||
    gateway.href !== gateway.origin + '/' ||
    !/^codex-free-[a-z-]+$/.test(config.profile)
  )
    throw new Error('Invalid loopback gateway or profile');
  const db = new DatabaseSync(
    join(process.env.APPDATA, 'FreeLLMAPI', 'freeapi.db'),
    { readOnly: true },
  );
  const expected = catalog[config.profile];
  if (!expected && config.profile !== 'codex-free-agents') {
    db.close();
    throw new Error('Unknown dedicated route');
  }
  const model = expected ? expected.join(':') : 'auto:' + config.profile;
  const caller = 'codex-claude/' + randomUUID();
  const provider = expected?.[0] ?? 'kilo';
  const cooldowns = new DatabaseSync(
    join(process.env.LOCALAPPDATA, 'uptime-agent-cooldowns.sqlite'),
  );
  cooldowns.exec(
    'PRAGMA busy_timeout=3000; CREATE TABLE IF NOT EXISTS provider_cooldowns (provider TEXT PRIMARY KEY, expires_at_ms INTEGER NOT NULL)',
  );
  const providerExpiry = () =>
    cooldowns
      .prepare('SELECT expires_at_ms FROM provider_cooldowns WHERE provider=?')
      .get(provider)?.expires_at_ms ?? 0;
  function recordProviderCooldown(expiry) {
    cooldowns
      .prepare(
        'INSERT INTO provider_cooldowns VALUES (?, ?) ON CONFLICT(provider) DO UPDATE SET expires_at_ms=MAX(expires_at_ms,excluded.expires_at_ms)',
      )
      .run(provider, expiry);
  }

  function assertFree() {
    if (provider === 'google') assertGoogleBinding(db);
    const profile = db
      .prepare(
        'SELECT id, auto_include_new_models FROM profiles WHERE name = ?',
      )
      .get(config.profile);
    if (!profile || profile.auto_include_new_models)
      throw new Error('Dedicated free routing profile is unavailable');
    const models = db
      .prepare(
        'SELECT m.platform, m.model_id, m.enabled, m.paid_input_per_m, m.paid_output_per_m FROM profile_models p JOIN models m ON m.id=p.model_db_id WHERE p.profile_id=? AND p.enabled=1',
      )
      .all(profile.id);
    if (
      !models.length ||
      (expected && models.length !== 1) ||
      models.some(
        (entry) =>
          entry.platform !== provider ||
          !entry.enabled ||
          !isApprovedModel(entry.platform, entry.model_id) ||
          (expected && entry.model_id !== expected[1]) ||
          (entry.paid_input_per_m ?? 0) !== 0 ||
          (entry.paid_output_per_m ?? 0) !== 0,
      )
    ) {
      throw new Error('Gateway profile has a non-approved route');
    }
    if (expected) {
      const variants = db
        .prepare(
          'SELECT endpoint_scope FROM models WHERE platform=? AND model_id=? AND enabled=1',
        )
        .all(...expected);
      if (variants.length !== 1 || variants[0].endpoint_scope)
        throw new Error('Dedicated route has multiple catalog variants');
    }
    return models;
  }

  function cooldownUntil() {
    const query = db.prepare(
      'SELECT MAX(expires_at_ms) AS expiry FROM rate_limit_cooldowns WHERE platform = ? AND model_id = ?',
    );
    return Math.max(
      providerExpiry(),
      Math.min(
        ...assertFree().map(
          ({ platform, model_id: id }) => query.get(platform, id).expiry ?? 0,
        ),
      ),
    );
  }

  async function request(path, body, { signal, beta } = {}) {
    const wait = cooldownUntil() - Date.now();
    if (wait > 0) {
      return Response.json(
        {
          error: {
            type: 'rate_limit_error',
            message: 'Free provider cooldown is active',
          },
        },
        {
          status: 429,
          headers: { 'Retry-After': String(Math.ceil(wait / 1000)) },
        },
      );
    }
    const key = db
      .prepare('SELECT value FROM settings WHERE key=?')
      .get('unified_api_key')?.value;
    if (!/^freellmapi-[A-Za-z0-9_-]+$/.test(key ?? ''))
      throw new Error('Unified gateway credential is unavailable');
    const response = await fetch(new URL(path, gateway), {
      method: 'POST',
      redirect: 'error',
      signal,
      headers: {
        'Content-Type': 'application/json',
        'anthropic-version': '2023-06-01',
        Authorization: 'Bearer ' + key,
        'User-Agent': caller,
        ...(beta && { 'anthropic-beta': beta }),
      },
      body: JSON.stringify(body),
    });
    if (response.status === 429)
      recordProviderCooldown(
        Date.now() + retryDelay(response.headers.get('retry-after')),
      );
    return response;
  }

  function send(path, body, options) {
    if (
      !['/v1/responses', '/v1/messages', '/v1/messages/count_tokens'].includes(
        path,
      )
    )
      throw new Error('Unsupported agent inference path');
    return request(path, { ...body, model }, options);
  }

  function sendGemini(action, body, options) {
    const routes = assertFree();
    if (routes.length !== 1)
      throw new Error('Gemini requires a single-model free profile');
    const { model_id: id, platform } = routes[0];
    return request(geminiGatewayPath(action, id, platform), body, options);
  }

  async function bridge({ responses = false, dispatch = send } = {}) {
    const token = randomBytes(32).toString('base64url');
    const controller = new AbortController();
    const errors = [];
    const server = createServer(async (req, res) => {
      try {
        const path = new URL(req.url, gateway).pathname;
        if (
          req.method !== 'POST' ||
          !(responses
            ? path === '/v1/responses'
            : ['/v1/messages', '/v1/messages/count_tokens'].includes(path)) ||
          (req.headers.authorization !== 'Bearer ' + token &&
            req.headers['x-api-key'] !== token)
        ) {
          res.writeHead(403).end();
          return;
        }
        const chunks = [];
        let size = 0;
        for await (const chunk of req) {
          size += chunk.length;
          if (size > 512000) {
            res.writeHead(413).end();
            return;
          }
          chunks.push(chunk);
        }
        const client = new AbortController();
        res.once('close', () => client.abort());
        const response = await dispatch(
          path,
          JSON.parse(Buffer.concat(chunks)),
          {
            signal: AbortSignal.any([controller.signal, client.signal]),
            beta: req.headers['anthropic-beta'],
          },
        );
        if (!response.ok) errors.push(response.status);
        res.writeHead(response.status, {
          'Content-Type':
            response.headers.get('content-type') ?? 'application/json',
          ...(response.headers.has('retry-after') && {
            'Retry-After': response.headers.get('retry-after'),
          }),
        });
        if (response.body) await pipeline(Readable.fromWeb(response.body), res);
        else res.end();
      } catch {
        if (!res.headersSent)
          res.writeHead(502, { 'Content-Type': 'application/json' });
        if (!res.destroyed)
          res.end(
            '{"type":"error","error":{"type":"api_error","message":"Local agent bridge failed"}}',
          );
      }
    });
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    return {
      origin: 'http://127.0.0.1:' + server.address().port,
      token,
      errors,
      close: () => {
        controller.abort();
        server.closeAllConnections();
        return new Promise((resolve) => server.close(resolve));
      },
    };
  }

  function analytics() {
    const requests = db
      .prepare(
        'SELECT platform, model_id AS model, served_model AS servedModel, status FROM requests WHERE client_user_agent = ? ORDER BY id',
      )
      .all(caller);
    const attempts = db
      .prepare(
        'SELECT DISTINCT a.platform,a.model_id AS model FROM request_attempts a JOIN requests r ON r.attempts_request_id=a.request_id WHERE r.client_user_agent=?',
      )
      .all(caller);
    if (
      [...requests, ...attempts].some(
        (route) =>
          route.platform &&
          (route.platform !== provider ||
            !isApprovedModel(route.platform, route.model) ||
            (expected && route.model !== expected[1])),
      )
    ) {
      throw new Error('Gateway analytics detected an unexpected route');
    }
    return requests;
  }

  return {
    model,
    provider,
    send,
    sendGemini,
    bridge,
    analytics,
    cooldownUntil,
    close: () => {
      cooldowns.close();
      db.close();
    },
  };
}
module.exports = { createGateway, retryDelay, geminiGatewayPath };
