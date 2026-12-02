const { Pool } = require('pg');
const logger = require('../utils/logger');

function createPool(config) {
  const pool = new Pool({
    connectionString: config.DATABASE_URL,
    connectionTimeoutMillis: 3000,
    query_timeout: 3000,
  });
  pool.on('error', (error) => logger.error('postgres.pool', error));
  return pool;
}

module.exports = { createPool };
