const { createAlertOutboxRepository } = require('../repositories/alertOutbox');
const { openAlertQueue } = require('../queues/alerts');
const logger = require('../utils/logger');

const DEFAULT_BATCH_SIZE = 10;
const DEFAULT_LEASE_SECONDS = 60;
const DEFAULT_POLL_INTERVAL_MS = 5000;

function createAlertOutboxDispatcher({
  pool,
  redisConnection,
  queue = openAlertQueue(redisConnection),
  record = () => {},
}) {
  const outbox = createAlertOutboxRepository();

  let pollTimer = null;
  let activePassPromise = null;
  let isStopping = false;
  let started = false;

  async function dispatchPass({ batchSize = DEFAULT_BATCH_SIZE } = {}) {
    // Reclaim expired leases first
    const reclaimed = await outbox.reclaimStaleLeases(pool, { limit: 100 });
    if (reclaimed)
      void record('outbox_lease_reclaimed_total', undefined, reclaimed);

    // Claim a bounded batch of intents with 60s leases
    const claimed = await outbox.claimIntents(pool, {
      limit: batchSize,
      leaseSeconds: DEFAULT_LEASE_SECONDS,
    });

    if (claimed.length === 0) return { processed: 0 };

    let processed = 0;
    for (const intent of claimed) {
      if (isStopping) break;

      const {
        intent_id,
        claim_token,
        payload,
        channel_id,
        channel_revision,
        user_id,
      } = intent;
      let enqueued = false;

      try {
        // Resolve recipients at dispatch time
        let delivery = null;

        if (channel_id) {
          // Configured channel - validate owner, revision, enabled
          const {
            rows: [channel],
          } = await pool.query(
            'SELECT 1 FROM alert_channels WHERE id=$1 AND user_id=$2 AND revision=$3 AND enabled',
            [channel_id, user_id, channel_revision],
          );

          if (!channel) {
            // Stale or deleted configured channel - abandon
            await outbox.abandonIntent(pool, intent_id, claim_token);
            continue;
          }

          delivery = {
            channelId: channel_id,
            channelRevision: channel_revision,
            userId: user_id,
          };
        } else {
          // No configured channel - fallback to account email only if zero configured channels
          const {
            rows: [user],
          } = await pool.query(
            'SELECT email FROM users WHERE id = $1 AND NOT EXISTS (SELECT 1 FROM alert_channels WHERE user_id = $1)',
            [user_id],
          );
          if (!user) {
            // No user or has configured channels - abandon
            await outbox.abandonIntent(pool, intent_id, claim_token);
            continue;
          }
          delivery = { to: user.email };
        }

        // Enqueue to BullMQ with intent_id as deterministic jobId
        await queue.add(
          'incident-alert',
          { ...payload, ...delivery },
          {
            jobId: intent_id,
            attempts: 4,
            backoff: { type: 'exponential', delay: 2000 },
            removeOnComplete: { age: 86400 * 30, count: 5000 },
            removeOnFail: { age: 86400 * 30, count: 5000 },
          },
        );
        enqueued = true;

        // Mark as dispatched (fenced by claim_token and active lease)
        if (await outbox.markDispatched(pool, intent_id, claim_token)) {
          processed++;
          void record('outbox_dispatched_total');
        }
      } catch (error) {
        logger.error('alert.outbox_dispatch', error);
        void record('outbox_failed_total');
        // Enqueue failure - retry with fenced markFailed only if not yet enqueued
        if (!enqueued) {
          try {
            await outbox.markFailed(pool, intent_id, claim_token);
          } catch (markError) {
            logger.error('alert.outbox_retry', markError);
          }
        }
        // If enqueued succeeded, leave for lease recovery; do not call markFailed
      }
    }

    return { processed };
  }

  async function startScheduler({
    intervalMs = DEFAULT_POLL_INTERVAL_MS,
    batchSize = DEFAULT_BATCH_SIZE,
  } = {}) {
    if (started || isStopping) return;
    started = true;

    isStopping = false;

    async function pollLoop() {
      if (isStopping) return;

      try {
        activePassPromise = dispatchPass({ batchSize });
        await activePassPromise;
      } catch (error) {
        logger.error('alert.outbox_poll', error);
      } finally {
        activePassPromise = null;
      }

      if (!isStopping) {
        pollTimer = setTimeout(pollLoop, intervalMs);
      }
    }

    // Initial immediate pass
    pollLoop();
  }

  async function stopScheduler() {
    isStopping = true;

    if (pollTimer) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }

    // Wait for active pass to complete
    if (activePassPromise) {
      try {
        await activePassPromise;
      } catch (error) {
        logger.error('alert.outbox_shutdown', error);
      }
    }

    // Close queue connection even if pass rejected
    await queue.close();
  }

  return {
    dispatchPass,
    startScheduler,
    stopScheduler,
  };
}

module.exports = { createAlertOutboxDispatcher };
