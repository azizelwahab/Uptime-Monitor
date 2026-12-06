const { performance } = require('node:perf_hooks');
const { safeRequest } = require('../utils/ssrf');
const { scheduledCheckId } = require('../utils/checkId');
const { loadScheduledMonitor, schedulerId } = require('../queues/monitors');
const { appendCheckResult } = require('../repositories/checkResults');
const { applyCheck } = require('../repositories/incidents');
const { markRollup } = require('../repositories/rollups');
const { observeHeartbeat } = require('./heartbeatChecks');

function classify(error) {
  const code = error.code ?? '';
  if (code === 'ABORT_ERR' || code === 'ETIMEDOUT') return 'timeout';
  if (code === 'UNSAFE_TARGET' || code === 'ERR_INVALID_URL') return 'ssrf';
  if (['ENOTFOUND', 'EAI_AGAIN', 'EAI_FAIL', 'ENODATA'].includes(code))
    return 'dns';
  if (/^(ERR_TLS|ERR_SSL|CERT_|DEPTH_|UNABLE_TO_|SELF_SIGNED)/.test(code))
    return 'tls';
  return 'network';
}

async function probeHttp(monitor, request = safeRequest) {
  const startedAt = new Date();
  const start = performance.now();
  let statusCode = null;
  let failure;
  let certificate;
  let certificateError;
  const secure = monitor.url.startsWith('https:');
  try {
    const result = await request(monitor.url, {
      timeoutMs: monitor.timeout_ms,
    });
    statusCode = result.statusCode;
    if (secure) certificate = result.certificate;
    failure = statusCode === monitor.expected_status ? null : 'http_status';
  } catch (error) {
    failure = classify(error);
    if (secure && failure === 'tls')
      certificateError = /^[A-Z0-9_]{1,80}$/.test(error.code)
        ? error.code
        : 'TLS_FAILURE';
  }
  return {
    startedAt,
    checkedAt: new Date(),
    durationMs: Math.round(performance.now() - start),
    statusCode,
    success: failure === null,
    failure,
    ...(certificate && { certificate }),
    ...(certificateError && { certificateError }),
  };
}

function createCheckProcessor({
  pool,
  collection,
  dispatchAlert,
  record,
  probe = probeHttp,
}) {
  return async (job) => {
    const monitor = await loadScheduledMonitor(pool, job);
    if (!monitor) return record('checks_skipped_total');
    // BullMQ 5 serializes the occurrence in its generated ID. prevMillis is
    // internal to the scheduler and is absent on a job read back by a Worker.
    const key = schedulerId(monitor.id);
    const prefix = 'repeat:' + key + ':';
    const timestamp = job.id?.startsWith(prefix) && job.id.slice(prefix.length);
    const occurrence = Number(timestamp);
    if (
      !/^\d+$/.test(timestamp ?? '') ||
      !Number.isSafeInteger(occurrence) ||
      !Number.isFinite(new Date(occurrence).getTime()) ||
      job.repeatJobKey !== key
    ) {
      throw new Error('Invalid scheduler occurrence');
    }
    const checkId = scheduledCheckId(monitor.id, job.id);
    let check = await collection.findOne({ checkId });
    if (!check) {
      const scheduledAt = new Date(occurrence);
      const outcome =
        monitor.kind === 'heartbeat'
          ? observeHeartbeat(monitor, scheduledAt)
          : await probe(monitor);
      if (!outcome) return record('checks_skipped_total');
      check = {
        checkId,
        monitorId: monitor.id,
        revision: monitor.revision,
        scheduledAt,
        ...outcome,
      };
      if (!(await appendCheckResult(collection, check)))
        check = await collection.findOne({ checkId });
      else
        await record(
          check.success ? 'checks_success_total' : 'checks_failure_total',
          check.durationMs,
        );
    }
    if (!check) throw new Error('Canonical check result is unavailable');
    await markRollup(pool, check);
    if (check.revision !== monitor.revision)
      return record('checks_skipped_total');
    const transition = await applyCheck(pool, check);
    if (transition?.incident) await dispatchAlert?.(transition);
  };
}

module.exports = { probeHttp, createCheckProcessor };
