const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { existsSync, readFileSync, readdirSync, statSync } = require('node:fs');
const { homedir, tmpdir } = require('node:os');
const { delimiter, join, resolve } = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const origin = 'http://127.0.0.1:31415';
const checkpointStatuses = new Set([
  'native-pending',
  'native-complete',
  'native-usage-limit',
  'native-failed',
  'free-pending',
  'free-complete',
]);
const searchProviders = new Set(['parallel', 'keenable']);
const decisionProviders = new Set(['halx', 'aisense']);
const agentFiles = [
  'agent-auto.js',
  'antigravity.js',
  'claude-client.js',
  'codex-free.js',
  'config.example.json',
  'diagnostics.js',
  'gateway.js',
  'launchers.ps1',
  'orchestrator.js',
  'routes.js',
  'team.js',
];

function agentAvailability(env = process.env, home = homedir()) {
  const windows = process.platform === 'win32';
  const path = (env.PATH ?? env.Path ?? '').split(delimiter).filter(Boolean);
  function find(command, folders = [], extensions = ['']) {
    return [...path, ...folders]
      .map((folder) => folder.trim().replace(/^"|"$/g, ''))
      .some(
        (folder) =>
          folder &&
          extensions.some((extension) =>
            fileExists(join(folder, command + extension)),
          ),
      );
  }
  const codex = find(
    'codex',
    env.APPDATA ? [join(env.APPDATA, 'npm')] : [],
    windows ? ['.exe', '.cmd', '.ps1'] : [''],
  );
  const claude = find(
    'claude',
    [join(home, '.local', 'bin')],
    windows ? ['.exe', '.cmd'] : [''],
  );
  const antigravity = find(
    'agy',
    [
      join(home, '.gemini', 'bin'),
      ...(env.LOCALAPPDATA ? [join(env.LOCALAPPDATA, 'agy', 'bin')] : []),
    ],
    windows ? ['.exe'] : [''],
  );
  return {
    node: process.versions.node,
    git: find('git', [], windows ? ['.exe', '.cmd'] : ['']),
    codex,
    claude,
    antigravity,
    nativeAuth: 'Check in the native launcher',
  };
}

function fileExists(path) {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function parseWorktrees(output) {
  return output
    .split('\0\0')
    .filter(Boolean)
    .map((entry) => {
      const fields = entry.split('\0');
      const value = (key) =>
        fields
          .find((field) => field.startsWith(key + ' '))
          ?.slice(key.length + 1);
      const path = value('worktree');
      return {
        path,
        commit: value('HEAD'),
        branch: value('branch')?.replace(/^refs\/heads\//, '') ?? '(detached)',
        available: Boolean(path && existsSync(path)),
      };
    });
}

function worktrees(repository) {
  const result = spawnSync(
    'git',
    ['-C', repository, 'worktree', 'list', '--porcelain', '-z'],
    {
      encoding: 'utf8',
      timeout: 4000,
      windowsHide: true,
    },
  );
  return result.status === 0 ? parseWorktrees(result.stdout) : [];
}

function teamLock(repository) {
  const result = spawnSync(
    'git',
    [
      '-C',
      repository,
      'rev-parse',
      '--path-format=absolute',
      '--git-common-dir',
    ],
    { encoding: 'utf8', timeout: 4000, windowsHide: true },
  );
  if (result.status !== 0) return null;
  const path = join(result.stdout.trim(), 'uptime-agent-team.lock');
  if (!fileExists(path)) return null;
  try {
    const pid = Number(readFileSync(path, 'utf8'));
    if (!Number.isSafeInteger(pid) || pid <= 0) return { lock: 'invalid' };
    process.kill(pid, 0);
    return { lock: 'present', ownerProcessExists: true };
  } catch (error) {
    return {
      lock: 'present',
      ownerProcessExists: error.code === 'ESRCH' ? false : null,
    };
  }
}

function withDatabase(folder, name, read) {
  if (!folder || !fileExists(join(folder, name))) return null;
  let db;
  try {
    db = new DatabaseSync(join(folder, name), { readOnly: true });
    db.exec('PRAGMA busy_timeout=1000');
    return read(db);
  } catch {
    return null;
  } finally {
    db?.close();
  }
}

function readProviders(db, now) {
  const providers = db
    .prepare(
      `
    SELECT k.platform, COUNT(*) AS configuredEntries,
      SUM(CASE WHEN k.enabled = 1 THEN 1 ELSE 0 END) AS enabled,
      (SELECT COUNT(*) FROM models m WHERE m.platform = k.platform AND m.enabled = 1) AS enabledModels,
      (SELECT COUNT(*) FROM models m WHERE m.platform = k.platform AND m.enabled = 1 AND m.supports_tools = 1) AS catalogToolModels
    FROM api_keys k GROUP BY k.platform ORDER BY k.platform
  `,
    )
    .all()
    .map((row) => ({
      ...row,
      category: searchProviders.has(row.platform)
        ? 'search'
        : decisionProviders.has(row.platform)
          ? 'decision'
          : 'inference candidate',
    }));
  const profiles = db
    .prepare(
      `
    SELECT p.name AS profile, p.auto_include_new_models AS autoInclude,
      m.platform, m.model_id AS model, m.supports_tools AS catalogTools,
      m.context_window AS catalogContext, m.paid_input_per_m AS catalogInputPrice,
      m.paid_output_per_m AS catalogOutputPrice
    FROM profiles p JOIN profile_models pm ON pm.profile_id = p.id
    JOIN models m ON m.id = pm.model_db_id
    WHERE p.name LIKE 'codex-free-%' AND pm.enabled = 1 AND m.enabled = 1
    ORDER BY p.name, pm.priority
  `,
    )
    .all();
  const cooldowns = db
    .prepare(
      `
    SELECT platform, model_id AS model, MAX(expires_at_ms) AS until
    FROM rate_limit_cooldowns WHERE expires_at_ms > ?
    GROUP BY platform, model_id ORDER BY platform, model_id
  `,
    )
    .all(now);
  const successfulRoutes = db
    .prepare(
      `
    SELECT platform, model_id AS model, COUNT(*) AS successfulRequests,
      MAX(created_at) AS lastObserved
    FROM requests WHERE status = 'success' AND client_user_agent LIKE 'codex-claude/%'
    GROUP BY platform, model_id ORDER BY platform, model_id
  `,
    )
    .all();
  return {
    providers: publicCatalogRows(providers),
    profiles: publicCatalogRows(profiles),
    cooldowns: publicCatalogRows(cooldowns).map((row) => ({
      ...row,
      remainingSeconds: Math.ceil((row.until - now) / 1000),
    })),
    successfulRoutes: publicCatalogRows(successfulRoutes),
  };
}

function publicCatalogRows(rows) {
  const hidden =
    /AIza[A-Za-z0-9_-]{28,}|freellmapi-[A-Za-z0-9_-]{18,}|sk-[A-Za-z0-9_-]{18,}|gh[pousr]_[A-Za-z0-9]{24,}/i;
  return rows.filter((row) =>
    ['platform', 'profile', 'model'].every(
      (key) =>
        row[key] == null ||
        (/^[\w./:+@-]{1,180}$/.test(row[key]) && !hidden.test(row[key])),
    ),
  );
}

function checkpointSummary(folder = tmpdir()) {
  let candidates;
  try {
    candidates = readdirSync(folder, { withFileTypes: true })
      .filter(
        (entry) =>
          entry.isDirectory() && /^agent-checkpoint-[\w-]+$/.test(entry.name),
      )
      .map((entry) => join(folder, entry.name, 'checkpoint.json'))
      .flatMap((path) => {
        try {
          const stat = statSync(path);
          return stat.isFile() && stat.size < 16000
            ? [{ path, when: stat.mtimeMs }]
            : [];
        } catch {
          return [];
        }
      });
  } catch {
    return [];
  }
  return candidates
    .sort((left, right) => right.when - left.when)
    .slice(0, 8)
    .flatMap(({ path, when }) => {
      try {
        const { status } = JSON.parse(readFileSync(path, 'utf8'));
        if (!checkpointStatuses.has(status)) return [];
        return [{ path, status, updated: new Date(when).toISOString() }];
      } catch {
        return [];
      }
    });
}

function installStatus(repository, install) {
  function digest(path) {
    try {
      return createHash('sha256').update(readFileSync(path)).digest('hex');
    } catch {
      return null;
    }
  }
  const missing = [];
  const differences = [];
  for (const file of agentFiles) {
    const installed = install ? digest(join(install, file)) : null;
    if (!installed) {
      missing.push(file);
      continue;
    }
    const source = digest(join(repository, 'tools', 'agents', file));
    if (source && source !== installed) differences.push(file);
  }
  return { missing, differences };
}

function testReceipt(install) {
  if (!install) return null;
  try {
    const path = join(install, 'test-status.json');
    if (statSync(path).size > 4000) return null;
    const { passed, failed, at } = JSON.parse(readFileSync(path, 'utf8'));
    if (
      ![passed, failed].every(
        (value) => Number.isSafeInteger(value) && value >= 0,
      ) ||
      typeof at !== 'string' ||
      !Number.isFinite(Date.parse(at))
    )
      return null;
    return { passed, failed, at: new Date(at).toISOString() };
  } catch {
    return null;
  }
}

async function gatewayHealth() {
  try {
    const response = await fetch(origin + '/health', {
      redirect: 'error',
      signal: AbortSignal.timeout(2500),
    });
    await response.body?.cancel();
    return {
      origin,
      reachable: true,
      healthy: response.ok,
      status: response.status,
    };
  } catch {
    return { origin, reachable: false, healthy: false };
  }
}

async function collect(mode, repository) {
  const gateway = await gatewayHealth();
  const now = Date.now();
  const local = process.env.LOCALAPPDATA;
  const install = local ? join(local, 'UptimeMonitorAgentTools') : null;
  const dbDirectory = process.env.APPDATA
    ? join(process.env.APPDATA, 'FreeLLMAPI')
    : null;
  const inventory = withDatabase(dbDirectory, 'freeapi.db', (db) =>
    readProviders(db, now),
  );
  const localCooldowns = withDatabase(
    local,
    'uptime-agent-cooldowns.sqlite',
    (db) =>
      db
        .prepare(
          'SELECT provider, expires_at_ms AS until FROM provider_cooldowns WHERE expires_at_ms > ? ORDER BY provider',
        )
        .all(now),
  );
  const policyFile = join(__dirname, 'routes.js');
  const verifiedPolicy = fileExists(policyFile)
    ? (require(policyFile).routesByUse ?? null)
    : null;
  const providerStatus = {
    gateway,
    verifiedPolicy,
    inventory,
    localCooldowns,
    quota:
      'Catalog context and highlighted successes are observations. Account quota and headroom are not verified by this command.',
  };
  if (mode === 'models') return providerStatus;

  const agents = agentAvailability();
  const registeredWorktrees = worktrees(repository);
  const blockers = [];
  if (!gateway.healthy) blockers.push('Gateway health check did not pass');
  if (!inventory) blockers.push('FreeLLMAPI inventory could not be read');
  if (!registeredWorktrees.length)
    blockers.push('No worktrees found for this repository');
  for (const name of ['codex', 'claude', 'antigravity', 'git'])
    if (!agents[name]) blockers.push(name + ' executable could not be located');
  const result = {
    ...providerStatus,
    agents,
    worktrees: registeredWorktrees,
    team: teamLock(repository),
    recentCheckpoints: checkpointSummary(),
    latestRecordedTests: testReceipt(install),
    blockers,
  };
  if (mode === 'doctor')
    result.launcherFiles = installStatus(repository, install);
  return result;
}

async function main() {
  const [mode, repository = '.', ...extra] = process.argv.slice(2);
  if (!['status', 'doctor', 'models'].includes(mode) || extra.length)
    throw new Error('Usage: diagnostics.js status|doctor|models [repository]');
  console.log(
    JSON.stringify(await collect(mode, resolve(repository)), null, 2),
  );
}

if (require.main === module) {
  main().catch(() => {
    console.error(
      'Diagnostics could not complete. Use status, doctor or models with an optional repository path.',
    );
    process.exitCode = 1;
  });
}

module.exports = { parseWorktrees, readProviders, checkpointSummary };
