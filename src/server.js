const { parseEnv } = require('./config/env');
const { createPool } = require('./config/postgres');
const { createRedis } = require('./config/redis');
const { createMongo, checkResults } = require('./config/mongodb');
const { createReadiness } = require('./services/readiness');
const { createAuthRepository } = require('./repositories/auth');
const { createAuthService } = require('./services/auth');
const { createMonitorRepository } = require('./repositories/monitors');
const { createHeartbeatRepository } = require('./repositories/heartbeats');
const { readAnalytics } = require('./repositories/rollups');
const {
  createAlertChannelRepository,
} = require('./repositories/alertChannels');
const {
  openMonitorQueue,
  createMonitorScheduler,
} = require('./queues/monitors');
const { createApp } = require('./app');
const { openAlertQueue, createAlertDispatcher } = require('./queues/alerts');
const { createApiMetrics } = require('./services/metrics');
const logger = require('./utils/logger');

async function closeServer(server, closeReadiness, graceMs = 5000) {
  const drained = new Promise((resolve) => server.close(resolve));
  // An incomplete HTTP request can otherwise hold the process past Docker's stop deadline.
  const deadline = setTimeout(() => server.closeAllConnections(), graceMs);
  try {
    await drained;
  } finally {
    clearTimeout(deadline);
    await closeReadiness();
  }
}

function start() {
  const config = parseEnv();
  const pool = createPool(config);
  const mongo = createMongo(config);
  const readiness = createReadiness(config, pool, mongo);
  const auth = createAuthService(createAuthRepository(pool), config);
  const redis = createRedis(config, { producer: true });
  const queue = openMonitorQueue(redis);
  const alerts = openAlertQueue(redis);
  const server = createApp({
    checkReadiness: readiness.check,
    auth,
    metrics: createApiMetrics(redis, [queue, alerts]),
    heartbeats: {
      config,
      verifyAccess: auth.verifyAccess,
      repository: createHeartbeatRepository(pool, config.MAX_MONITORS_PER_USER),
      scheduler: createMonitorScheduler(pool, queue, redis),
      dispatchAlert: createAlertDispatcher(pool, alerts),
    },
    alertChannels: {
      verifyAccess: auth.verifyAccess,
      repository: createAlertChannelRepository(
        pool,
        config.MAX_ALERT_CHANNELS_PER_USER,
      ),
    },
    monitors: {
      verifyAccess: auth.verifyAccess,
      repository: createMonitorRepository(pool, config.MAX_MONITORS_PER_USER),
      scheduler: createMonitorScheduler(pool, queue, redis),
      telemetry: checkResults(mongo, config),
      analytics: (...args) => readAnalytics(pool, ...args),
      config,
    },
    production: config.NODE_ENV === 'production',
  }).listen(config.PORT, config.HOST, () => logger.info('api.listening'));
  let closing;
  const close = () => {
    const closeServices = async () => {
      try {
        await Promise.all([queue.close(), alerts.close()]);
      } finally {
        redis.disconnect();
        await readiness.close();
      }
    };
    closing ??= closeServer(server, closeServices).catch((error) => {
      logger.error('api.shutdown', error);
      process.exitCode = 1;
    });
  };
  server.on('error', (error) => {
    logger.error('api.listen', error);
    process.exitCode = 1;
    close();
  });
  process.once('SIGINT', close);
  process.once('SIGTERM', close);
}

if (require.main === module) {
  try {
    start();
  } catch (error) {
    if (error.message.startsWith('Invalid environment:'))
      console.error(error.message);
    else logger.error('api.startup', { name: 'Error' });
    process.exitCode = 1;
  }
}

module.exports = { closeServer };
