const { DatabaseSync } = require('node:sqlite');
const { join } = require('node:path');
const { writeFileSync, existsSync } = require('node:fs');
const {
  catalog,
  googleBinding,
  googleBindingPath,
  assertGoogleBinding,
} = require('./routes');

const lightning = 'nvidia/nemotron-3.5-lightning:free';
const ultra = 'nvidia/nemotron-3-ultra-550b-a55b:free';
const geminiLightning = 'gemini-3.1-flash-lite';
const geminiUltra = 'gemini-3.5-flash-lite';
const profiles = [
  ['codex-free-lightning', [lightning]],
  ['codex-free-ultra', [ultra]],
  ['codex-free-gemini-lightning', [geminiLightning]],
  ['codex-free-gemini-ultra', [geminiUltra]],
  ['codex-free-agents', [ultra, lightning]],
];

function main() {
  const db = new DatabaseSync(
    join(process.env.APPDATA, 'FreeLLMAPI', 'freeapi.db'),
  );
  const confirmGoogle = process.argv[2] === '--confirm-google-free-project';
  if (process.argv.length > (confirmGoogle ? 3 : 2)) {
    db.close();
    throw new Error('Unsupported setup option');
  }
  if (confirmGoogle && !existsSync(googleBindingPath())) {
    writeFileSync(googleBindingPath(), googleBinding(db), {
      flag: 'wx',
      mode: 0o600,
    });
  }
  db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; BEGIN IMMEDIATE');
  try {
    for (const [name, ids] of profiles) {
      const platform = catalog[name]?.[0] ?? 'kilo';
      if (platform === 'google') {
        if (!confirmGoogle) continue;
        assertGoogleBinding(db);
      }
      const existing = db
        .prepare('SELECT id FROM profiles WHERE name=?')
        .get(name);
      if (existing) continue;
      const created = db
        .prepare(
          "INSERT INTO profiles(name,type,sort_order,auto_include_new_models,routing_strategy) VALUES (?,'custom',(SELECT COALESCE(MAX(sort_order),0)+1 FROM profiles),0,'priority')",
        )
        .run(name);
      for (const [index, id] of ids.entries()) {
        const model = db
          .prepare(
            'SELECT id FROM models WHERE platform=? AND model_id=? AND enabled=1 AND supports_tools=1 AND coalesce(paid_input_per_m,0)=0 AND coalesce(paid_output_per_m,0)=0',
          )
          .get(platform, id);
        if (!model) throw new Error('Required free catalog row missing');
        db.prepare(
          'INSERT INTO profile_models(profile_id,model_db_id,priority,enabled) VALUES(?,?,?,1)',
        ).run(created.lastInsertRowid, model.id, index + 1);
      }
    }
    db.exec('COMMIT');
    console.log(
      'Dedicated profile names exist. The bridge independently validates membership before each request.',
    );
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  } finally {
    db.close();
  }
}

try {
  main();
} catch {
  console.error(
    'Could not provision FreeLLMAPI 0.16.60 profiles. Existing profiles were preserved.',
  );
  process.exitCode = 1;
}
