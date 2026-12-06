const { createAlertOutboxRepository } = require('./alertOutbox');

const { insertIntent } = createAlertOutboxRepository();

async function captureAlertIntents(db, { monitor, incident, event }) {
  const { rows: channels } = await db.query(
    'SELECT id, revision, enabled FROM alert_channels WHERE user_id = $1',
    [monitor.user_id],
  );

  const enabledChannels = channels.filter((channel) => channel.enabled);

  if (enabledChannels.length > 0) {
    for (const channel of enabledChannels) {
      await insertIntent(db, {
        userId: monitor.user_id,
        incidentId: incident.id,
        channelId: channel.id,
        channelRevision: channel.revision,
        event,
      });
    }
  } else if (channels.length === 0) {
    await insertIntent(db, {
      userId: monitor.user_id,
      incidentId: incident.id,
      channelId: null,
      channelRevision: null,
      event,
    });
  }
}

module.exports = { captureAlertIntents };
