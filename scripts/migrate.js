const { readdir, readFile } = require('node:fs/promises');
const path = require('node:path');
const { parseEnv } = require('../src/config/env');
const { createPool } = require('../src/config/postgres');
const {
  createMongo,
  checkResults,
  ensureCheckIndexes,
} = require('../src/config/mongodb');
const logger = require('../src/utils/logger');

async function migratePostgres(pool) {
  const directory = path.join(__dirname, '..', 'migrations');
  const names = (await readdir(directory))
    .filter((file) => /^\d{3}_.+\.sql$/.test(file))
    .sort();
  const applied = [];
  const client = await pool.connect();
  try {
    // Serialize migration runners within this database. Closing the session releases the lock.
    await client.query('SELECT pg_advisory_lock(954127)');
    await client.query(
      'CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())',
    );
    const recorded = new Set(
      (await client.query('SELECT name FROM schema_migrations')).rows.map(
        (row) => row.name,
      ),
    );
    for (const name of names) {
      if (recorded.has(name)) continue;
      const sql = await readFile(path.join(directory, name), 'utf8');
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [
          name,
        ]);
        await client.query('COMMIT');
        applied.push(name);
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      }
    }
    return applied;
  } finally {
    client.release(true);
  }
}

async function migrate(config) {
  const pool = createPool(config);
  const mongo = createMongo(config);
  try {
    const applied = await migratePostgres(pool);
    await ensureCheckIndexes(checkResults(mongo, config));
    return applied;
  } finally {
    await Promise.all([pool.end(), mongo.close()]);
  }
}

if (require.main === module) {
  Promise.resolve()
    .then(() => migrate(parseEnv()))
    .then((applied) => {
      console.log('PostgreSQL migrations applied:', applied);
      console.log('MongoDB check-result indexes ensured');
    })
    .catch((error) => {
      if (error.message.startsWith('Invalid environment:'))
        console.error(error.message);
      else logger.error('migration.failed', error);
      process.exitCode = 1;
    });
}

module.exports = { migrate };
