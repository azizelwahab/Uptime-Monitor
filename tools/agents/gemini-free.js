const { spawn } = require('node:child_process');
const { existsSync } = require('node:fs');
const { mkdir, mkdtemp, realpath, rm, writeFile } = require('node:fs/promises');
const { dirname, join } = require('node:path');
const { runFree } = require('./antigravity');

const sourceTools = ['read_file', 'write_file', 'replace'];

function assertCleanContext() {
  const profile = process.env.USERPROFILE?.toLowerCase();
  for (let path = process.cwd(); ; path = dirname(path)) {
    if (
      existsSync(join(path, '.env')) ||
      (path.toLowerCase() !== profile && existsSync(join(path, '.gemini')))
    )
      throw new Error(
        'Gemini Free requires an isolated workspace without ancestor .env or .gemini settings',
      );
    if (dirname(path) === path) return;
  }
}

async function executeGemini(entry, model, prompt, _allowRegression, env) {
  const home = await mkdtemp(join(process.env.LOCALAPPDATA, 'gemini-free-'));
  try {
    const config = join(home, '.gemini', 'settings.json');
    await mkdir(dirname(config));
    await writeFile(
      config,
      JSON.stringify({
        security: {
          auth: {
            selectedType: 'gemini-api-key',
            enforcedType: 'gemini-api-key',
          },
          disableYoloMode: true,
        },
        tools: { core: sourceTools },
        telemetry: { enabled: false },
      }),
    );
    await writeFile(
      join(dirname(config), 'trustedFolders.json'),
      JSON.stringify({
        [await realpath(process.cwd())]: 'TRUST_FOLDER',
      }),
    );
    return await new Promise((resolve, reject) => {
      const child = spawn(
        process.execPath,
        [
          entry,
          '--model',
          model,
          '--approval-mode',
          'auto_edit',
          '--output-format',
          'stream-json',
          '--prompt',
          prompt,
        ],
        {
          env: {
            ...env,
            GEMINI_CLI_HOME: home,
            GEMINI_TELEMETRY_ENABLED: 'false',
          },
          stdio: ['ignore', 'inherit', 'inherit'],
          windowsHide: true,
        },
      );
      const timer = setTimeout(() => child.kill(), 90000);
      child.once('error', reject);
      child.once('close', (code) => {
        clearTimeout(timer);
        resolve(code ?? 1);
      });
    });
  } finally {
    await rm(home, { recursive: true, force: true, maxRetries: 3 });
  }
}

async function main() {
  const [prompt, ...extra] = process.argv.slice(2);
  if (!prompt || extra.length) throw new Error('Usage: gemini-free PROMPT');
  assertCleanContext();
  const entry = join(
    process.env.LOCALAPPDATA,
    'UptimeMonitorAgentTools',
    'gemini-cli',
    'node_modules',
    '@google',
    'gemini-cli',
    'bundle',
    'gemini.js',
  );
  if (!existsSync(entry))
    throw new Error('The pinned Gemini CLI is unavailable');
  process.exitCode = await runFree(entry, prompt, false, true, executeGemini);
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
