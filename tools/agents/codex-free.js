const { spawn } = require('node:child_process');
const { mkdtemp, rm } = require('node:fs/promises');
const { join } = require('node:path');
const { createGateway, retryDelay } = require('./gateway');
const { routesByUse } = require('./routes');
const { gatewayMode, verifiedOmniRoute } = require('./omniroute');

const gateway = 'http://127.0.0.1:31415';
const retryable = new Set([429, 502, 503, 504]);

function prioritizeProviders(routes) {
  const primary = new Map();
  const alternatives = [];
  for (const route of routes) {
    const provider = route.provider ?? route;
    if (primary.has(provider)) alternatives.push(route);
    else primary.set(provider, route);
  }
  return [...primary.values(), ...alternatives];
}

function routeResponses(
  routes,
  now = Date.now,
  onUnavailable = () => {},
  prepare = (body) => ({ ...body, store: false }),
) {
  const availableAt = new Map();
  const providerAvailableAt = new Map();
  const ordered = prioritizeProviders(routes);
  return async (path, body, { signal }) => {
    let retryAfter = Infinity;
    let rateLimited = false;
    for (const route of ordered) {
      const provider = route.provider ?? route;
      let gatewayCooldown;
      try {
        gatewayCooldown = route.cooldownUntil?.() ?? 0;
      } catch {
        continue;
      }
      const providerCooldown = Math.max(
        providerAvailableAt.get(provider) ?? 0,
        gatewayCooldown,
      );
      const wait =
        Math.max(providerCooldown, availableAt.get(route) ?? 0) - now();
      if (wait > 0) {
        rateLimited ||= providerCooldown > now();
        retryAfter = Math.min(retryAfter, wait);
        continue;
      }
      let response;
      try {
        response = await route.send(path, prepare(body), {
          signal: AbortSignal.any([signal, AbortSignal.timeout(90000)]),
        });
      } catch {
        if (signal.aborted) throw signal.reason;
        response = new Response(null, { status: 502 });
      }
      const unsupportedTool =
        response.status === 400 &&
        body.tools?.length &&
        /(?:tools?|function.calling) (?:is |are )?not supported|does not support (?:tools?|function.calling)/i.test(
          JSON.stringify(
            (
              await response
                .clone()
                .json()
                .catch(() => null)
            )?.error?.message,
          ),
        );
      if (!retryable.has(response.status) && !unsupportedTool) return response;
      const cooldown = Math.max(
        1000,
        retryDelay(response.headers.get('retry-after'), now()),
      );
      if (response.status === 429) {
        rateLimited = true;
        providerAvailableAt.set(provider, now() + cooldown);
      } else {
        availableAt.set(route, now() + cooldown);
      }
      retryAfter = Math.min(retryAfter, cooldown);
      await response.body?.cancel();
    }
    const delaySeconds = Number.isFinite(retryAfter)
      ? Math.ceil(retryAfter / 1000)
      : 30;
    onUnavailable(delaySeconds);
    return Response.json(
      {
        error: {
          message: 'Free routes temporarily unavailable',
          type: rateLimited ? 'rate_limit_error' : 'api_error',
        },
      },
      {
        status: rateLimited ? 429 : 503,
        headers: { 'Retry-After': String(delaySeconds) },
      },
    );
  };
}

async function main() {
  const args = process.argv.slice(2);
  const options = [];
  while (args.length > 1 && args[0].startsWith('--')) {
    const option = args.shift();
    if (option === '--json') options.push(option);
    else if (option === '--output-schema' && args.length > 1)
      options.push(option, args.shift());
    else throw new Error('Unsupported free Codex argument');
  }
  if (args.length !== 1) throw new Error('Usage: codex-free [--json] PROMPT');
  const home = await mkdtemp(
    join(process.env.LOCALAPPDATA, 'codex-free-home-'),
  );
  const routes = [];
  let bridge;
  try {
    const alternate = verifiedOmniRoute('responses');
    if (gatewayMode() !== 'omniroute')
      for (const profile of routesByUse.responses) {
        try {
          routes.push(createGateway({ gateway, profile }));
        } catch (error) {
          if (!alternate) throw error;
          console.error('Skipping unavailable FreeLLMAPI profile ' + profile);
        }
      }
    if (alternate) routes.push(alternate);
    bridge = await routes[0].bridge({
      responses: true,
      dispatch: routeResponses(routes, Date.now, (seconds) =>
        console.error(
          `Free routes unavailable. Earliest next attempt in ${seconds}s.`,
        ),
      ),
    });
    const config = [
      'model="auto:codex-free-ultra"',
      'model_provider="freellmapi"',
      'model_context_window=128000',
      'default_permissions="external_fixture"',
      'approval_policy="never"',
      'web_search="disabled"',
      'features.hooks=false',
      'features.plugins=false',
      'features.shell_snapshot=false',
      'windows.sandbox="mxc"',
      'permissions.external_fixture.filesystem={":minimal"="read",":workspace_roots"="write"}',
      'permissions.external_fixture.network.enabled=false',
      'shell_environment_policy.inherit="core"',
      'shell_environment_policy.exclude=["*API_KEY*","*TOKEN*","*SECRET*","*PASSWORD*"]',
      'model_providers.freellmapi.name="FreeLLMAPI"',
      'model_providers.freellmapi.base_url="' + bridge.origin + '/v1"',
      'model_providers.freellmapi.wire_api="responses"',
      'model_providers.freellmapi.env_key="FREELLMAPI_API_KEY"',
      'model_providers.freellmapi.requires_openai_auth=false',
      'model_providers.freellmapi.supports_websockets=false',
      'model_providers.freellmapi.request_max_retries=0',
      'model_providers.freellmapi.stream_max_retries=0',
    ];
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([key]) =>
        /^(path|pathext|systemroot|systemdrive|windir|comspec|temp|tmp|userprofile|appdata|localappdata|programdata|programfiles|username|userdomain|homedrive|homepath)$/i.test(
          key,
        ),
      ),
    );
    env.FREELLMAPI_API_KEY = bridge.token;
    env.CODEX_HOME = home;
    const executable = process.env.AGENT_CODEX_EXE;
    if (!executable)
      throw new Error('The launcher must supply AGENT_CODEX_EXE');
    const childArgs = [
      'exec',
      '--ignore-user-config',
      '--strict-config',
      '--ephemeral',
      '--skip-git-repo-check',
      ...config.flatMap((value) => ['-c', value]),
      ...options,
    ];
    const result = await new Promise((resolve, reject) => {
      const child = spawn(executable, childArgs, {
        env,
        stdio: ['pipe', 'inherit', 'inherit'],
      });
      child.stdin.on('error', () => {});
      child.stdin.end(args[0]);
      child.once('error', reject);
      child.once('close', resolve);
    });
    for (const route of routes) {
      for (const row of route.analytics())
        console.error('Free agent route ' + JSON.stringify(row));
    }
    process.exitCode = result ?? 1;
  } finally {
    if (bridge) await bridge.close();
    for (const route of routes) route.close();
    await rm(home, { recursive: true, force: true, maxRetries: 3 });
  }
}
if (require.main === module) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
module.exports = { routeResponses };
