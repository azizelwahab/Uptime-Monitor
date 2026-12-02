const { Worker } = require('bullmq');
const { writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { queueName } = require('../queues/health');

const heartbeatFile = join(tmpdir(), 'uptime-monitor-worker-heartbeat');

function startHealthWorker(connection) {
  return new Worker(
    queueName,
    () => writeFile(heartbeatFile, String(Date.now())),
    { connection },
  );
}

module.exports = { startHealthWorker, heartbeatFile };
