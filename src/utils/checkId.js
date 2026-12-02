const { createHash } = require('node:crypto');

function hash(parts) {
  // BullMQ and PostgreSQL provide string IDs. Reject incomplete keys before hashing.
  if (parts.some((part) => typeof part !== 'string' || part.trim() === '')) {
    throw new TypeError('Identifier components must be non-empty strings');
  }
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

function scheduledCheckId(monitorId, occurrenceId) {
  return hash(['scheduled-check', monitorId, occurrenceId]);
}

function incidentAlertJobId(incidentId, channelId, event) {
  if (event !== 'failure' && event !== 'recovery') {
    throw new TypeError('Alert event must be failure or recovery');
  }
  return hash(['incident-alert', incidentId, channelId, event]);
}

module.exports = { scheduledCheckId, incidentAlertJobId };
