const { DatabaseSync } = require('node:sqlite');
const { join } = require('node:path');
const { createServer } = require('node:http');
const { randomBytes, randomUUID } = require('node:crypto');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');

function retryDelay(header, now = Date.now()) {
  const milliseconds =
    header && /^\d+$/.test(header)
      ? Number(header) * 1000
      : header && Date.parse(header) - now;
  return Number.isFinite(milliseconds) && milliseconds > 0
    ? milliseconds
    : 30000;
}

const approved = new Set([
  'nvidia/nemotron-3.5-lightning:free',
  'nvidia/nemotron-3-ultra-550b-a55b:free',
]);

function createGateway(config) {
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
  const model = 'auto:' + config.profile;
  const caller = 'codex-claude/' + randomUUID();
  const provider = 'kilo';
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
      models.some(
        (entry) =>
          entry.platform !== 'kilo' ||
          !entry.enabled ||
          !approved.has(entry.model_id) ||
          (entry.paid_input_per_m ?? 0) !== 0 ||
          (entry.paid_output_per_m ?? 0) !== 0,
      )
    ) {
      throw new Error('Gateway profile has a non-approved route');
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

  async function send(path, body, { signal, beta } = {}) {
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
      body: JSON.stringify({ ...body, model }),
    });
    if (response.status === 429)
      recordProviderCooldown(
        Date.now() + retryDelay(response.headers.get('retry-after')),
      );
    return response;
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
        const response = await dispatch(
          path,
          JSON.parse(Buffer.concat(chunks)),
          {
            signal: controller.signal,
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
          (route.platform !== 'kilo' || !approved.has(route.model)),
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
    bridge,
    analytics,
    cooldownUntil,
    close: () => {
      cooldowns.close();
      db.close();
    },
  };
}
module.exports = { createGateway, retryDelay };
