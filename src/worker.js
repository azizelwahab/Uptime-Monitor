const { rmSync } = require('node:fs');
const { Worker, UnrecoverableError } = require('bullmq');
const { parseEnv } = require('./config/env');
const { createPool } = require('./config/postgres');
const { createRedis } = require('./config/redis');
const { createMongo, checkResults } = require('./config/mongodb');
const { ensureHealthSchedule } = require('./queues/health');
const { startHealthWorker, heartbeatFile } = require('./workers/health');
const {
  openMonitorQueue,
  createMonitorScheduler,
  startSchedulerReconciliation,
  queueName,
} = require('./queues/monitors');
const { alertQueueName, openAlertQueue } = require('./queues/alerts');
const { createCheckProcessor } = require('./services/checks');
const {
  createAlertOutboxDispatcher,
} = require('./services/alertOutboxDispatcher');
const { createWorkerMetrics } = require('./services/metrics');
const { runRollups } = require('./repositories/rollups');
const { createSmtp, createAlertProcessor } = require('./workers/alerts');
const logger = require('./utils/logger');

async function start() {
  const config = parseEnv();
  rmSync(heartbeatFile, { force: true });
  const schedulerConnection = createRedis(config);
  try {
    // Wait for the producer's initial connection before issuing queue commands.
    await new Promise((resolve, reject) => {
      schedulerConnection.once('ready', resolve);
      schedulerConnection.once('error', reject);
    });
    await ensureHealthSchedule(schedulerConnection);
  } finally {
    schedulerConnection.disconnect();
  }
  const connection = createRedis(config, { worker: true });
  const worker = startHealthWorker(connection);
  worker.on('error', (error) => logger.error('worker.error', error));
  const pool = createPool(config);
  const producer = createRedis(config, { producer: true });
  const queue = openMonitorQueue(producer);
  const outboxDispatcher = createAlertOutboxDispatcher({
    pool,
    redisConnection: producer,
  });
  outboxDispatcher.startScheduler();
  const mongo = createMongo(config);
  const smtp = createSmtp(config);
  const collection = checkResults(mongo, config);
  const stopRollups = startSchedulerReconciliation(
    { reconcile: () => runRollups(pool, collection) },
    30000,
    'rollup.worker',
  );
  const record = createWorkerMetrics(producer);
  const check = createCheckProcessor({
    pool,
    collection,
    record,
  });
  const checks = new Worker(
    queueName,
    async (job) => {
      // BullMQ repeatable jobs can otherwise be replayed indefinitely after stalls.
      if (job.attemptsStarted > 6)
        throw new UnrecoverableError(
          'Monitor occurrence exhausted its execution budget',
        );
      try {
        await check(job);
      } catch (error) {
        logger.error('monitor.check_infrastructure', error);
        throw new Error('Monitoring infrastructure failure', { cause: error });
      }
    },
    { connection, concurrency: 5 },
  );
  const alerts = new Worker(
    alertQueueName,
    createAlertProcessor(pool, smtp, config.SMTP_FROM),
    { connection, concurrency: 2 },
  );
  for (const [process, kind] of [
    [checks, 'check'],
    [alerts, 'alert'],
  ]) {
    process.on('error', (error) => logger.error(kind + '.worker_error', error));
    process.on('completed', () => void record(kind + '_jobs_completed_total'));
    process.on('failed', () => void record(kind + '_jobs_failed_total'));
  }
  let stopReconciliation;
  const beginReconciliation = () => {
    stopReconciliation = startSchedulerReconciliation(
      createMonitorScheduler(pool, queue, producer),
    );
  };
  producer.once('ready', beginReconciliation);

  let closing = false;
  const close = async () => {
    if (closing) return;
    closing = true;
    try {
      producer.off('ready', beginReconciliation);
      await Promise.all([
        worker.close(),
        checks.close(),
        alerts.close(),
        stopReconciliation?.(),
        stopRollups(),
        outboxDispatcher.stopScheduler(),
      ]);
      await queue.close();
      await Promise.all([pool.end(), mongo.close()]);
      smtp.close();
      rmSync(heartbeatFile, { force: true });
    } catch (error) {
      logger.error('worker.shutdown', error);
      process.exitCode = 1;
    } finally {
      connection.disconnect();
      producer.disconnect();
    }
  };
  process.once('SIGINT', close);
  process.once('SIGTERM', close);
  logger.info('worker.started');
}

start().catch((error) => {
  if (error.message.startsWith('Invalid environment:'))
    console.error(error.message);
  else logger.error('worker.startup', error);
  process.exitCode = 1;
});
