const nodemailer = require('nodemailer');
const { createPool } = require('../config/postgres');
const { createMongo } = require('../config/mongodb');
const { createRedis } = require('../config/redis');

function createReadiness(config) {
  const pg = createPool(config);
  const mongo = createMongo(config);
  const redis = createRedis(config);
  const smtp = nodemailer.createTransport({
    host: config.SMTP_HOST,
    port: config.SMTP_PORT,
    secure: config.SMTP_SECURE,
    connectionTimeout: 3000,
    greetingTimeout: 3000,
    socketTimeout: 3000,
  });
  return {
    async check() {
      await Promise.all([
        pg.query('SELECT 1'),
        mongo.db(config.MONGODB_DB).command({ ping: 1 }),
        redis.ping(),
        smtp.verify(),
      ]);
    },
    async close() {
      redis.disconnect();
      smtp.close();
      await Promise.all([pg.end(), mongo.close()]);
    },
  };
}

module.exports = { createReadiness };
