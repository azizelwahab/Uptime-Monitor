const { createServer } = require('node:http');
const { randomBytes } = require('node:crypto');
const { spawn } = require('node:child_process');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { join } = require('node:path');
const { existsSync } = require('node:fs');
const { DatabaseSync } = require('node:sqlite');
const { createGateway, retryDelay } = require('./gateway');
const { routeResponses } = require('./codex-free');
const { routesByUse } = require('./routes');
const { gatewayMode, verifiedOmniRoute } = require('./omniroute');

const google = 'generativelanguage.googleapis.com';
const models = new Set(['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite']);

function googleFailure(status, reason) {
  if (
    status === 401 ||
    status === 403 ||
    reason === 'API_KEY_INVALID' ||
    reason === 'API_KEY_EXPIRED'
  )
    return 'Gemini rejected the key or its permissions';
  if (status === 429) return 'Gemini quota or rate limit reached';
  if (status === 404)
    return 'The selected Gemini model is unavailable to this project';
  if (status >= 500) return 'Gemini temporarily unavailable';
  return 'Gemini rejected the request';
}

async function checkModel(key, model, cooldown, fetchModel = fetch) {
  let response;
  try {
    response = await fetchModel(
      'https://' + google + '/v1beta/models/' + model,
      {
        headers: { 'x-goog-api-key': key },
        redirect: 'error',
        signal: AbortSignal.timeout(15000),
      },
    );
  } catch {
    throw new Error('Could not connect to Gemini to validate the key');
  }
  if (response.status === 429) {
    cooldown.set(Date.now() + retryDelay(response.headers.get('retry-after')));
  }
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    const reason = Array.isArray(body?.error?.details)
      ? body.error.details.find((detail) => typeof detail.reason === 'string')
          ?.reason
      : undefined;
    throw new Error(
      googleFailure(response.status, reason) +
        ' (HTTP ' +
        response.status +
        ')',
    );
  }
  if (!body?.supportedGenerationMethods?.includes('generateContent')) {
    throw new Error(
      'Gemini did not confirm generation support for the selected model',
    );
  }
}

function upstreamUrl(method, input, model) {
  const url = new URL(input, 'http://127.0.0.1');
  const base = '/v1beta/models/';
  const name = url.pathname.startsWith(base)
    ? url.pathname.slice(base.length)
    : '';
  const actions = ['streamGenerateContent', 'generateContent', 'countTokens'];
  const action = actions.find((value) =>
    [model, google + '/models/' + model].some(
      (id) => name === id + ':' + value,
    ),
  );
  if (method !== 'POST' || !action || !models.has(model)) return null;
  return (
    'https://' +
    google +
    base +
    model +
    ':' +
    action +
    (action === 'streamGenerateContent' ? '?alt=sse' : '')
  );
}

async function createRelay({
  key,
  model,
  fetchUpstream = fetch,
  cooldown,
  onStatus = () => {},
}) {
  const token = randomBytes(32).toString('base64url');
  const server = createServer(async (req, res) => {
    try {
      const target = upstreamUrl(req.method, req.url, model);
      if (req.headers['x-goog-api-key'] !== token || !target)
        return res.writeHead(403).end();
      const wait = (cooldown?.get() ?? 0) - Date.now();
      if (wait > 0) {
        return res
          .writeHead(429, { 'Retry-After': String(Math.ceil(wait / 1000)) })
          .end();
      }
      const controller = new AbortController();
      res.on('close', () => controller.abort());
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 1024 * 1024) return res.writeHead(413).end();
        chunks.push(chunk);
      }
      const payload = JSON.parse(Buffer.concat(chunks));
      if (
        payload.cachedContent ||
        payload.tools?.some((tool) =>
          Object.keys(tool).some((name) => name !== 'functionDeclarations'),
        )
      ) {
        return res.writeHead(403).end();
      }
      const response = await fetchUpstream(target, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.any([
          controller.signal,
          AbortSignal.timeout(120000),
        ]),
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
        body: JSON.stringify(payload),
      });
      const retry = response.headers.get('retry-after');
      onStatus(response.status);
      if (response.status === 429)
        cooldown?.set(Date.now() + retryDelay(retry));
      res.writeHead(response.status, {
        'Content-Type':
          response.headers.get('content-type') ?? 'application/json',
        ...(retry && { 'Retry-After': retry }),
      });
      if (response.ok && response.body)
        await pipeline(Readable.fromWeb(response.body), res);
      else {
        await response.body?.cancel();
        res.end();
      }
    } catch {
      if (!res.headersSent) res.writeHead(502);
      if (!res.destroyed) res.end();
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return {
    token,
    origin: 'http://127.0.0.1:' + server.address().port,
    close() {
      server.closeAllConnections();
      return new Promise((resolve) => server.close(resolve));
    },
  };
}

function apiArgs(model, prompt, allowRegression = false) {
  if (!models.has(model))
    throw new Error('Model is outside the Gemini free-tier allowlist');
  return [
    '--settings',
    JSON.stringify({
      modelProvider: 'gemini',
      useG1Credits: false,
      allowNonWorkspaceAccess: false,
      toolPermission: 'request-review',
      enableTerminalSandbox: true,
      ...(allowRegression && {
        permissions: { allow: ['command(node regression.js)'] },
      }),
      customModelsConfig: {
        customModels: {
          'local-free-gemini': {
            modelName: 'gemini-api://' + google + '/models/' + model,
          },
        },
      },
    }),
    '--model',
    'local-free-gemini',
    '--sandbox',
    '--disable-slash-commands',
    '--print-timeout',
    '90s',
    '--output-format',
    'json',
    '--print',
    prompt,
  ];
}

function isolatedEnvironment(relay) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) =>
      /^(path|pathext|systemroot|systemdrive|windir|comspec|temp|tmp|userprofile|appdata|localappdata|programdata|programfiles|username|userdomain|homedrive|homepath)$/i.test(
        name,
      ),
    ),
  );
  return {
    ...env,
    GEMINI_API_KEY: relay.token,
    GOOGLE_GEMINI_BASE_URL: relay.origin,
  };
}

const workspaceFileTools = new Set([
  'read_file',
  'write_file',
  'edit_file',
  'replace',
]);

function fileToolPayload(payload) {
  const tools = (payload.tools ?? [])
    .map(({ functionDeclarations = [] }) => ({
      functionDeclarations: functionDeclarations.filter(({ name }) =>
        workspaceFileTools.has(name),
      ),
    }))
    .filter(({ functionDeclarations }) => functionDeclarations.length);
  return { ...payload, tools };
}

async function runFree(
  executable,
  prompt,
  allowRegression,
  fileOnly = false,
  execute = runAntigravity,
) {
  if (!executable || !prompt)
    throw new Error('Supply an Antigravity free prompt');
  const gateways = [];
  // Antigravity needs a Gemini-shaped model name. The relay dispatches the
  // Gemini payload to an approved provider-qualified route.
  const model = 'gemini-3.5-flash-lite';
  let relay;
  try {
    const routes = [];
    const alternate = verifiedOmniRoute('gemini');
    for (const profile of gatewayMode() === 'omniroute'
      ? []
      : routesByUse.gemini) {
      let gateway;
      try {
        gateway = createGateway({
          gateway: 'http://127.0.0.1:31415',
          profile,
        });
        gateway.cooldownUntil();
        gateways.push(gateway);
        routes.push({ ...gateway, send: gateway.sendGemini });
      } catch {
        gateway?.close();
        console.error('Skipping unavailable dedicated profile ' + profile);
      }
    }
    if (alternate) {
      gateways.push(alternate);
      routes.push({ ...alternate, send: alternate.sendGemini });
    }
    if (!routes.length)
      throw new Error('No verified Gemini gateway route is configured');
    const earliest = Math.min(...routes.map((route) => route.cooldownUntil()));
    if (earliest > Date.now())
      throw new Error(
        'Verified Gemini routes cooling down for ' +
          Math.ceil((earliest - Date.now()) / 1000) +
          's',
      );
    const dispatch = routeResponses(
      routes,
      Date.now,
      () => {},
      (body) => body,
    );
    relay = await createRelay({
      model,
      fetchUpstream: (target, { body, signal }) => {
        const action = new URL(target).pathname.split(':').at(-1);
        const payload = JSON.parse(body);
        return dispatch(action, fileOnly ? fileToolPayload(payload) : payload, {
          signal,
        });
      },
      onStatus: (status) => {
        if (status >= 400)
          console.error('Free Gemini endpoint returned HTTP ' + status);
      },
    });
    const result = await execute(
      executable,
      model,
      prompt,
      allowRegression,
      isolatedEnvironment(relay),
    );
    let reports = gateways.flatMap((gateway) => gateway.analytics());
    if (result === 0 && !reports.length) {
      // FreeLLMAPI writes streaming analytics after closing the response.
      await new Promise((resolve) => setTimeout(resolve, 300));
      reports = gateways.flatMap((gateway) => gateway.analytics());
    }
    console.error('Free agent routes ' + JSON.stringify(reports));
    if (result === 0 && !reports.some((route) => route.status === 'success'))
      throw new Error('No successful approved Gemini route was recorded');
    return result;
  } finally {
    if (relay) await relay.close();
    for (const gateway of gateways) gateway.close();
  }
}

function runAntigravity(executable, model, prompt, allowRegression, env) {
  return run(
    executable,
    apiArgs(model, prompt, allowRegression),
    env,
    'ignore',
    true,
  );
}

async function main() {
  if (process.argv[2] === 'free') {
    const [, , , executable, permission, prompt] = process.argv;
    process.exitCode = await runFree(
      executable,
      prompt,
      permission === 'regression',
      permission === 'file-only',
    );
    return;
  }
  if (process.argv[2] === 'native') {
    const env = Object.fromEntries(
      Object.entries(process.env).filter(
        ([name]) =>
          !/^(GEMINI_API_KEY|GOOGLE_GEMINI_BASE_URL|AGY_ADC_AUTH|GOOGLE_GENAI_USE_VERTEXAI)$/i.test(
            name,
          ),
      ),
    );
    process.exitCode = await run(
      process.argv[3],
      [
        '--settings',
        JSON.stringify({ modelProvider: '', useG1Credits: false }),
        '--sandbox',
      ],
      env,
      'inherit',
    );
    return;
  }
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  let settings;
  try {
    settings = JSON.parse(
      Buffer.concat(chunks)
        .toString()
        .replace(/^\uFEFF/, ''),
    );
  } catch {
    throw new Error('Invalid Antigravity launch input');
  }
  const { executable, prompt, key, allowRegression } = settings;
  if (settings.mode === 'free') {
    process.exitCode = await runFree(
      executable,
      prompt,
      allowRegression === true,
    );
    return;
  }
  const model =
    settings.model === 'gemini-2.5-flash-lite'
      ? 'gemini-3.5-flash-lite'
      : settings.model;
  if (model !== settings.model)
    console.error('Using the current Gemini 3.5 Flash-Lite model.');
  if (!executable || !prompt) throw new Error('Missing Antigravity arguments');
  const args = apiArgs(model, prompt, allowRegression === true);
  if (typeof key !== 'string' || !/^[\x21-\x7e]{1,4096}$/.test(key))
    throw new Error('No usable Gemini API key was supplied');
  const db = new DatabaseSync(
    join(process.env.LOCALAPPDATA, 'uptime-agent-cooldowns.sqlite'),
  );
  db.exec(
    'PRAGMA busy_timeout=3000; CREATE TABLE IF NOT EXISTS provider_cooldowns (provider TEXT PRIMARY KEY, expires_at_ms INTEGER NOT NULL)',
  );
  const gatewayPath = join(process.env.APPDATA, 'FreeLLMAPI', 'freeapi.db');
  const gatewayDb = existsSync(gatewayPath)
    ? new DatabaseSync(gatewayPath, { readOnly: true })
    : null;
  const cooldown = {
    get: () =>
      Math.max(
        db
          .prepare(
            "SELECT expires_at_ms FROM provider_cooldowns WHERE provider='google'",
          )
          .get()?.expires_at_ms ?? 0,
        gatewayDb
          ?.prepare(
            "SELECT MAX(expires_at_ms) AS expiry FROM rate_limit_cooldowns WHERE platform='google'",
          )
          .get()?.expiry ?? 0,
      ),
    set: (expiry) =>
      db
        .prepare(
          "INSERT INTO provider_cooldowns VALUES ('google', ?) ON CONFLICT(provider) DO UPDATE SET expires_at_ms=MAX(expires_at_ms,excluded.expires_at_ms)",
        )
        .run(expiry),
  };
  let relay;
  try {
    const wait = (cooldown.get() ?? 0) - Date.now();
    if (wait > 0)
      throw new Error(
        'Google cooldown active for ' + Math.ceil(wait / 1000) + 's',
      );
    await checkModel(key, model, cooldown);
    relay = await createRelay({
      key,
      model,
      cooldown,
      onStatus: (status) => {
        if (status >= 400)
          console.error(googleFailure(status) + ' (HTTP ' + status + ')');
      },
    });
    const childEnv = isolatedEnvironment(relay);
    process.exitCode = await run(
      executable,
      args,
      childEnv,
      'ignore',
      true,
      settings.verifyFixture ? 'GEMINI_OK' : undefined,
    );
    if (settings.verifyFixture && process.exitCode === 0) {
      const prompt =
        'Read the disposable calc.js and fix subtraction to addition. Create regression.js using node:assert/strict to assert require("./calc")(2,3) equals 5. Run exactly node regression.js. Report whether the regression passed. Stay in this fixture directory.';
      process.exitCode = await run(
        executable,
        apiArgs(model, prompt, true),
        childEnv,
        'ignore',
        true,
      );
    }
  } finally {
    if (relay) await relay.close();
    gatewayDb?.close();
    db.close();
  }
}

function run(executable, args, env, stdin, json = false, marker) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, {
      env,
      stdio: [stdin, json ? 'pipe' : 'inherit', 'inherit'],
    });
    let output = '';
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk) => {
      output += chunk;
      if (output.length > 1024 * 1024) child.kill();
    });
    child.once('error', () => reject(new Error('Could not start Antigravity')));
    child.once('close', (code) => {
      if (!json || code !== 0) return resolve(code ?? 1);
      try {
        const report = JSON.parse(output);
        console.log(JSON.stringify(report));
        resolve(
          report.status === 'SUCCESS' &&
            report.response?.trim() &&
            (!marker || report.response.trim() === marker) &&
            !report.denied_actions?.length
            ? 0
            : 1,
        );
      } catch {
        reject(new Error('Antigravity returned no structured report'));
      }
    });
  });
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
module.exports = {
  createRelay,
  upstreamUrl,
  apiArgs,
  checkModel,
  googleFailure,
  runFree,
};
