const { readFileSync } = require('node:fs');
const { intervalMs } = require('../src/queues/health');
const { heartbeatFile } = require('../src/workers/health');

try {
  const timestamp = Number(readFileSync(heartbeatFile, 'utf8'));
  const age = Date.now() - timestamp;
  process.exitCode = age >= 0 && age < 4 * intervalMs ? 0 : 1;
} catch {
  process.exitCode = 1;
}
