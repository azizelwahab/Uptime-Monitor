const Redis = require('ioredis');
const logger = require('../utils/logger');

function createRedis(config, { worker = false, producer = false } = {}) {
  const redis = new Redis(config.REDIS_URL, {
    connectTimeout: 3000,
    maxRetriesPerRequest: worker ? null : 1,
    ...(worker ? {} : { commandTimeout: 3000 }),
    ...(producer
      ? { enableOfflineQueue: false, autoResendUnfulfilledCommands: false }
      : {}),
  });
  redis.on('error', (error) => logger.error('redis.connection', error));
  return redis;
}

module.exports = { createRedis };
