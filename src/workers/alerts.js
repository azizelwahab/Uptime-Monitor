const { UnrecoverableError } = require('bullmq');
const nodemailer = require('nodemailer');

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
      'Target: ' + target,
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
module.exports = { createSmtp, createEmailProcessor };
