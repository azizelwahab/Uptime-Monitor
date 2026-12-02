const { Queue } = require('bullmq');
const { z } = require('zod');
const { transaction } = require('../repositories/transaction');
const logger = require('../utils/logger');

const queueName = 'monitor-checks';
const jobName = 'check-monitor';
const prefix = 'monitor-';
const monitorId = z.uuid();
const jobData = z.strictObject({
  monitorId,
  revision: z.number().int().positive(),
});
const schedulerId = (id) => prefix + id;
const batchSize = 100;

function openMonitorQueue(connection) {
  const queue = new Queue(queueName, { connection });
  queue.on('error', (error) => logger.error('monitor.queue', error));
  return queue;
}

function createMonitorScheduler(pool, queue, connection) {
  function requireRedis() {
    if (connection && connection.status !== 'ready')
      throw new Error('Monitor scheduler connection unavailable');
  }

  async function sync(id) {
    requireRedis();
    await transaction(pool, async (client) => {
      // Every writer locks before reading PostgreSQL so late callers cannot restore old revisions.
      await client.query(
        'SELECT pg_advisory_xact_lock(hashtextextended($1, 41940))',
        [id],
      );
      const {
        rows: [monitor],
      } = await client.query(
        'SELECT interval_seconds, revision, kind FROM monitors WHERE id = $1 AND enabled',
        [id],
      );
      const key = schedulerId(id);
      requireRedis();
      const current = await queue.getJobScheduler(key);
      if (!monitor) {
        if (current) await queue.removeJobScheduler(key);
        return;
      }
      const every =
        (monitor.kind === 'heartbeat'
          ? Math.min(60, monitor.interval_seconds)
          : monitor.interval_seconds) * 1000;
      const data = current?.template?.data;
      if (
        current?.every === every &&
        current.name === jobName &&
        data?.revision === monitor.revision &&
        data.monitorId === id
      )
        return;
      await queue.upsertJobScheduler(
        key,
        { every },
        {
          name: jobName,
          data: { monitorId: id, revision: monitor.revision },
          opts: {
            attempts: 3,
            backoff: { type: 'exponential', delay: 1000 },
            removeOnComplete: { count: 500 },
            removeOnFail: { count: 500 },
          },
        },
      );
    });
  }

  async function reconcile() {
    requireRedis();
    let after = null;
    for (;;) {
      const { rows } = await pool.query(
        'SELECT id FROM monitors WHERE enabled AND ($1::uuid IS NULL OR id > $1) ORDER BY id LIMIT $2',
        [after, batchSize],
      );
      for (const { id } of rows) await sync(id);
      if (rows.length < batchSize) break;
      after = rows.at(-1).id;
    }

    // Walk backward so deleting entries in a page does not shift lower pages.
    for (
      let end = (await queue.getJobSchedulersCount()) - 1;
      end >= 0;
      end -= batchSize
    ) {
      const schedulers = await queue.getJobSchedulers(
        Math.max(0, end - batchSize + 1),
        end,
      );
      const ids = schedulers.flatMap(({ key }) => {
        const id = key.startsWith(prefix) && key.slice(prefix.length);
        return id && monitorId.safeParse(id).success ? [id] : [];
      });
      if (!ids.length) continue;
      const { rows } = await pool.query(
        'SELECT id FROM monitors WHERE enabled AND id = ANY($1::uuid[])',
        [ids],
      );
      const current = new Set(rows.map(({ id }) => id));
      for (const id of ids) if (!current.has(id)) await sync(id);
    }
  }

  return { sync, reconcile };
}

function startSchedulerReconciliation(
  scheduler,
  intervalMs = 30000,
  event = 'monitor.reconciliation',
) {
  let timer;
  let stopped = false;
  let running;
  function run() {
    running = scheduler
      .reconcile()
      .catch((error) => logger.error(event, error))
      .finally(() => {
        if (!stopped) timer = setTimeout(run, intervalMs);
      });
  }
  run();
  return async () => {
    stopped = true;
    clearTimeout(timer);
    await running;
  };
}

async function loadScheduledMonitor(pool, job) {
  const parsed = jobData.safeParse(job.data);
  if (job.name !== jobName || !parsed.success) return null;
  const {
    rows: [monitor],
  } = await pool.query(
    'SELECT * FROM monitors WHERE id = $1 AND revision = $2 AND enabled',
    [parsed.data.monitorId, parsed.data.revision],
  );
  return monitor ?? null;
}

module.exports = {
  queueName,
  schedulerId,
  openMonitorQueue,
  createMonitorScheduler,
  startSchedulerReconciliation,
  loadScheduledMonitor,
};
