const { Queue } = require('bullmq');
const { incidentAlertJobId } = require('../utils/checkId');
const logger = require('../utils/logger');

const alertQueueName = 'monitor-alerts';

function openAlertQueue(connection, options = {}) {
  const queue = new Queue(alertQueueName, { ...options, connection });
  queue.on('error', (error) => logger.error('alert.queue', error));
  return queue;
}

function createAlertDispatcher(pool, queue) {
  return async ({ monitor, incident, event }) => {
    const {
      rows: [user],
    } = await pool.query('SELECT email FROM users WHERE id = $1', [
      monitor.user_id,
    ]);
    if (!user) return;
    const { rows: channels } = await pool.query(
      'SELECT id, revision, enabled FROM alert_channels WHERE user_id = $1',
      [monitor.user_id],
    );
    // A configured but disabled channel suppresses the default account email.
    const url = monitor.url && new URL(monitor.url);
    if (url) {
      url.search = '';
      url.hash = '';
      url.username = '';
      url.password = '';
    }
    const payload = {
      name: monitor.name,
      target: url?.href ?? null,
      event,
      monitorId: monitor.id,
      incidentId: incident.id,
      openedAt: incident.opened_at.toISOString(),
      resolvedAt: incident.resolved_at?.toISOString() ?? null,
      failure: incident.failure_reason,
    };
    const recipients = channels.length
      ? channels.filter((channel) => channel.enabled)
      : [{ id: monitor.user_id, to: user.email }];
    await Promise.all(
      recipients.map((channel) => {
        const delivery = channel.to
          ? { to: channel.to }
          : {
              channelId: channel.id,
              channelRevision: channel.revision,
              userId: monitor.user_id,
            };
        return queue.add(
          'incident-alert',
          { ...payload, ...delivery },
          {
            jobId: incidentAlertJobId(incident.id, channel.id, event),
            attempts: 4,
            backoff: { type: 'exponential', delay: 2000 },
            removeOnComplete: { age: 86400 * 30, count: 5000 },
            removeOnFail: { age: 86400 * 30, count: 5000 },
          },
        );
      }),
    );
  };
}

module.exports = { alertQueueName, openAlertQueue, createAlertDispatcher };
