const { Queue } = require('bullmq');

const queueName = 'worker-health';
const intervalMs = 5000;

async function ensureHealthSchedule(connection) {
  const queue = new Queue(queueName, { connection });
  try {
    await queue.upsertJobScheduler(
      'health',
      { every: intervalMs },
      {
        name: 'heartbeat',
        opts: { removeOnComplete: 1, removeOnFail: 10 },
      },
    );
  } finally {
    await queue.close();
  }
}

module.exports = { queueName, intervalMs, ensureHealthSchedule };
