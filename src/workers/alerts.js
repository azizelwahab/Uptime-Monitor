const { UnrecoverableError } = require('bullmq');
const nodemailer = require('nodemailer');
const { createWebhookProcessor } = require('./webhooks');

function createSmtp(config) {
  return nodemailer.createTransport({
    host: config.SMTP_HOST,
    port: config.SMTP_PORT,
    secure: config.SMTP_SECURE,
    connectionTimeout: 3000,
    greetingTimeout: 3000,
    socketTimeout: 5000,
  });
}

function createEmailProcessor(smtp, from) {
  return async ({ data }) => {
    const {
      to,
      name,
      target,
      event,
      incidentId,
      openedAt,
      resolvedAt,
      failure,
    } = data;
    const lines = [
      'Monitor: ' + name,
      'Target: ' + (target ?? 'heartbeat'),
      'Event: ' + event,
      'Incident: ' + incidentId,
      'Opened: ' + openedAt,
      'Failure: ' + failure,
    ];
    if (resolvedAt) {
      lines.push(
        'Resolved: ' + resolvedAt,
        'Downtime seconds: ' +
          (Date.parse(resolvedAt) - Date.parse(openedAt)) / 1000,
      );
    }
    try {
      await smtp.sendMail({
        from,
        to,
        subject: 'Uptime Monitor ' + event,
        text: lines.join('\n'),
      });
    } catch (error) {
      // BullMQ records error messages, so only persist generic details.
      if (error.responseCode >= 500 && error.responseCode < 600)
        throw new UnrecoverableError('Permanent SMTP failure');
      throw new Error('Temporary SMTP failure', { cause: error });
    }
  };
}
function createAlertProcessor(
  pool,
  smtp,
  from,
  webhook = createWebhookProcessor(),
) {
  const email = createEmailProcessor(smtp, from);
  return async (job) => {
    const { channelId, channelRevision, userId } = job.data;
    if (!channelId) return email(job);
    const {
      rows: [channel],
    } = await pool.query(
      'SELECT kind, destination, signing_secret FROM alert_channels WHERE id=$1 AND user_id=$2 AND revision=$3 AND enabled',
      [channelId, userId, channelRevision],
    );
    if (!channel) return;
    if (channel.kind === 'webhook') return webhook(job, channel);
    return email({ data: { ...job.data, to: channel.destination } });
  };
}

module.exports = { createSmtp, createEmailProcessor, createAlertProcessor };
