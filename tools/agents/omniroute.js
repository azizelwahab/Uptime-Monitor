const { execFileSync } = require('node:child_process');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { createAgentBridge, retryDelay } = require('./gateway');

const origin = 'http://127.0.0.1:20128';
const model = 'orfree/openrouter/free';
const provider = 'omniroute-openrouter-free';
const inferencePaths = new Set([
  '/v1/responses',
  '/v1/messages',
  '/v1/messages/count_tokens',
]);
const geminiActions = new Set([
  'generateContent',
  'streamGenerateContent',
  'countTokens',
]);

function localKey() {
  try {
    const key = execFileSync(
      join(
        process.env.SystemRoot,
        'System32',
        'WindowsPowerShell',
        'v1.0',
        'powershell.exe',
      ),
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        [
          "$path = Join-Path $env:LOCALAPPDATA 'UptimeMonitorAgentTools/omniroute-key.dpapi'",
          '$secure = ConvertTo-SecureString ([IO.File]::ReadAllText($path)) -ErrorAction Stop',
          '$pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)',
          'try { [Console]::Write([Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer)) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer); $secure.Dispose() }',
        ].join('; '),
      ],
      {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        windowsHide: true,
        timeout: 5000,
      },
    );
    if (/^[\x21-\x7e]{8,512}$/.test(key)) return key;
  } catch {
    // Keep Windows credential errors and subprocess output private.
  }
  throw new Error('The local OmniRoute credential is unavailable');
}

function createOmniRoute({
  key = localKey(),
  fetchLocal = fetch,
  now = Date.now,
  guard = () => {},
} = {}) {
  const reports = [];
  let cooldown = 0;
  async function request(path, body, { signal } = {}, gemini = false) {
    guard();
    if (cooldown > now())
      return new Response(null, {
        status: 429,
        headers: {
          'Retry-After': String(Math.ceil((cooldown - now()) / 1000)),
        },
      });
    const payload = { ...body };
    // Client routing controls must never replace the dedicated free route.
    for (const field of [
      'model',
      'models',
      'route',
      'provider',
      'transforms',
      'fallbacks',
      'preset',
      'extra_body',
    ])
      delete payload[field];
    if (!gemini) payload.model = model;
    const response = await fetchLocal(origin + path, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.any(
        [signal, AbortSignal.timeout(30000)].filter(Boolean),
      ),
      headers: {
        Authorization: 'Bearer ' + key,
        'Content-Type': 'application/json',
        'anthropic-version': '2023-06-01',
        ...(gemini && { 'x-goog-api-key': key }),
        ...(path.startsWith('/v1/messages') && { 'x-api-key': key }),
      },
      body: JSON.stringify(payload),
    });
    if (response.status === 429)
      cooldown = now() + retryDelay(response.headers.get('retry-after'), now());
    reports.push({
      gateway: 'OmniRoute',
      platform: 'openrouter',
      model,
      protocol: path.split('?')[0],
      httpStatus: response.status,
      status: response.ok ? 'success' : 'error',
    });
    return response;
  }
  const route = {
    model,
    provider,
    send(path, body, options) {
      if (!inferencePaths.has(path))
        throw new Error('Unsupported OmniRoute inference path');
      return request(path, body, options);
    },
    sendGemini(action, body, options) {
      if (!geminiActions.has(action))
        throw new Error('Unsupported OmniRoute Gemini operation');
      const suffix = action === 'streamGenerateContent' ? '?alt=sse' : '';
      return request(
        '/v1beta/models/' + encodeURIComponent(model) + ':' + action + suffix,
        body,
        options,
        true,
      );
    },
    analytics: () => [...reports],
    cooldownUntil: () => cooldown,
    close() {},
  };
  route.bridge = ({ responses = false, dispatch = route.send } = {}) =>
    createAgentBridge({ responses, dispatch });
  return route;
}

function gatewayMode() {
  const mode = process.env.AGENT_FREE_GATEWAY ?? 'freellmapi';
  if (!['freellmapi', 'omniroute', 'fallback'].includes(mode))
    throw new Error('Unsupported free gateway mode');
  return mode;
}

function assertPolicy() {
  const db = new DatabaseSync(
    join(process.env.APPDATA, 'OmniRoute', 'storage.sqlite'),
    { readOnly: true },
  );
  try {
    const route = db
      .prepare('SELECT base_url,api_type FROM provider_nodes WHERE prefix=?')
      .get('orfree');
    const key = db
      .prepare(
        'SELECT is_active,allowed_models,allowed_combos,allow_auto_combos,forced_model FROM api_keys WHERE name=? AND revoked_at IS NULL',
      )
      .get('AI-Agents-Free');
    const models = JSON.parse(key?.allowed_models ?? '[]');
    const onlyModel =
      key?.forced_model === model ||
      (!key?.forced_model && models.length === 1 && models[0] === model);
    if (
      route?.base_url !== 'https://openrouter.ai/api/v1' ||
      route.api_type !== 'chat' ||
      !key?.is_active ||
      key.allow_auto_combos ||
      !onlyModel ||
      JSON.parse(key.allowed_combos ?? '[]').length
    )
      throw new Error(
        'OmniRoute must restrict AI-Agents-Free to the configured free model without combos',
      );
  } finally {
    db.close();
  }
}

function verifiedOmniRoute(protocol) {
  const mode = gatewayMode();
  if (mode === 'freellmapi') return null;
  try {
    const receipt = JSON.parse(
      readFileSync(
        join(
          process.env.LOCALAPPDATA,
          'UptimeMonitorAgentTools',
          'omniroute-verified.json',
        ),
        'utf8',
      ),
    );
    if (
      receipt.origin === origin &&
      receipt.model === model &&
      receipt.protocols.includes(protocol)
    ) {
      assertPolicy();
      return createOmniRoute({ guard: assertPolicy });
    }
  } catch {
    // Fall back only when the caller opted in and the primary remains available.
  }
  if (mode === 'omniroute')
    throw new Error('No verified OmniRoute route for ' + protocol);
  return null;
}

module.exports = {
  assertPolicy,
  createOmniRoute,
  gatewayMode,
  localKey,
  model,
  origin,
  verifiedOmniRoute,
};
