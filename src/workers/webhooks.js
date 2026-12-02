const { createHmac } = require('node:crypto');
const { UnrecoverableError } = require('bullmq');
const { safeWebhookRequest } = require('../utils/ssrf');

function signWebhook(secret, timestamp, body) {
  return createHmac('sha256', secret)
    .update(timestamp + '.')
    .update(body)
    .digest('hex');
}

function createWebhookProcessor(send = safeWebhookRequest, clock = Date.now) {
  return async ({ id, data }, channel) => {
    const timestamp = String(Math.floor(clock() / 1000));
    const body = JSON.stringify({
      eventId: id,
      event: data.event,
      incidentId: data.incidentId,
      monitorId: data.monitorId,
      monitorName: data.name,
      target: data.target,
      occurredAt: data.resolvedAt ?? data.openedAt,
      failure: data.failure,
    });
    let statusCode;
    try {
      ({ statusCode } = await send(channel.destination, {
        body,
        timeoutMs: 5000,
        headers: {
          'X-Uptime-Timestamp': timestamp,
          'X-Uptime-Signature':
            'v1=' + signWebhook(channel.signing_secret, timestamp, body),
        },
      }));
    } catch (error) {
      if (error.code === 'UNSAFE_TARGET' || error.code === 'ERR_INVALID_URL')
        throw new UnrecoverableError('Unsafe webhook destination');
      throw new Error('Temporary webhook transport failure', { cause: error });
    }
    if (statusCode >= 200 && statusCode < 300) return;
    if (statusCode === 408 || statusCode === 429 || statusCode >= 500)
      throw new Error('Temporary webhook HTTP failure');
    throw new UnrecoverableError('Permanent webhook HTTP failure');
  };
}

module.exports = { signWebhook, createWebhookProcessor };
