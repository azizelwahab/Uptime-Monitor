const { DatabaseSync } = require('node:sqlite');
const { join } = require('node:path');

const lightning = 'nvidia/nemotron-3.5-lightning:free';
const ultra = 'nvidia/nemotron-3-ultra-550b-a55b:free';
const profiles = [
  ['codex-free-lightning', [lightning]],
  ['codex-free-ultra', [ultra]],
  ['codex-free-agents', [ultra, lightning]],
];

function main() {
  const db = new DatabaseSync(
    join(process.env.APPDATA, 'FreeLLMAPI', 'freeapi.db'),
  );
  db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; BEGIN IMMEDIATE');
  try {
    for (const [name, ids] of profiles) {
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
            "SELECT id FROM models WHERE platform='kilo' AND model_id=? AND enabled=1 AND supports_tools=1 AND coalesce(paid_input_per_m,0)=0 AND coalesce(paid_output_per_m,0)=0",
          )
          .get(id);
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
