const { DatabaseSync } = require('node:sqlite');
const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const {
  parseWorktrees,
  readProviders,
  checkpointSummary,
} = require('../../tools/agents/diagnostics');

test('reads NUL-delimited Git worktrees with spaces and detached checkouts', () => {
  const root = join(tmpdir(), 'agent worktrees');
  const rows = parseWorktrees(
    `worktree ${root}\0HEAD 1234\0branch refs/heads/agent/codex\0\0` +
      `worktree ${root}/testing\0HEAD 5678\0detached\0\0`,
  );
  expect(rows).toMatchObject([
    { path: root, commit: '1234', branch: 'agent/codex' },
    { path: root + '/testing', commit: '5678', branch: '(detached)' },
  ]);
});

test('reports provider catalog and successful route evidence without selecting credentials or raw errors', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(`
      CREATE TABLE api_keys (platform, enabled, encrypted_key);
      INSERT INTO api_keys VALUES ('kilo', 1, 'fixture private credential'), ('parallel', 1, 'fixture private search key');
      CREATE TABLE profiles (id, name, auto_include_new_models);
      INSERT INTO profiles VALUES (1, 'codex-free-ultra', 0);
      CREATE TABLE profile_models (profile_id, model_db_id, priority, enabled);
      INSERT INTO profile_models VALUES (1, 1, 1, 1);
      CREATE TABLE models (id, enabled, platform, model_id, supports_tools, context_window, paid_input_per_m, paid_output_per_m);
      INSERT INTO models VALUES (1, 1, 'kilo', 'fixture/model:free', 1, 64000, NULL, NULL);
      CREATE TABLE rate_limit_cooldowns (platform, model_id, expires_at_ms);
      INSERT INTO rate_limit_cooldowns VALUES ('kilo', 'fixture/model:free', 1000), ('kilo', 'expired', 20);
      CREATE TABLE requests (platform, model_id, status, client_user_agent, created_at, error);
      INSERT INTO requests VALUES ('kilo', 'fixture/model:free', 'success', 'codex-claude/test', '2025-05-10', NULL);
      INSERT INTO requests VALUES ('kilo', 'fixture/model:free', 'error', 'codex-claude/test', '2025-05-12', 'fixture private error');
    `);
    const report = readProviders(db, 100);
    expect(report.providers).toContainEqual({
      platform: 'parallel',
      configuredEntries: 1,
      enabled: 1,
      enabledModels: 0,
      catalogToolModels: 0,
      category: 'search',
    });
    expect(report.profiles).toMatchObject([
      { model: 'fixture/model:free', catalogTools: 1 },
    ]);
    expect(report.cooldowns).toMatchObject([
      { model: 'fixture/model:free', until: 1000 },
    ]);
    expect(report.successfulRoutes).toMatchObject([
      { model: 'fixture/model:free', successfulRequests: 1 },
    ]);
    expect(JSON.stringify(report)).not.toContain('fixture private');
  } finally {
    db.close();
  }
});

test('exposes only allowlisted checkpoint status and local checkpoint path', () => {
  const folder = mkdtempSync(join(tmpdir(), 'agent-diagnostics-'));
  try {
    const entry = join(folder, 'agent-checkpoint-old');
    mkdirSync(entry);
    writeFileSync(
      join(entry, 'checkpoint.json'),
      JSON.stringify({
        status: 'free-pending',
        taskFile: 'private task filename',
        prompt: 'private task text',
      }),
    );
    const report = checkpointSummary(folder);
    expect(report).toMatchObject([
      { status: 'free-pending', path: join(entry, 'checkpoint.json') },
    ]);
    expect(JSON.stringify(report)).not.toContain('private task');
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
