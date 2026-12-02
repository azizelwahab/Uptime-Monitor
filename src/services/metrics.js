const { performance } = require('node:perf_hooks');
const metricKey = 'uptime-monitor:metrics:v1';

function createWorkerMetrics(redis, key = metricKey) {
  return async (field, durationMs) => {
    try {
      const pipeline = redis.pipeline().hincrby(key, field, 1);
      if (Number.isFinite(durationMs))
        pipeline
          .hincrby(key, 'check_duration_ms_sum', durationMs)
          .hincrby(key, 'check_duration_count', 1);
      await pipeline.exec();
    } catch {
      // Monitoring results and alerts do not depend on recording metrics.
    }
  };
}

function createApiMetrics(redis, queues, key = metricKey) {
  let count = 0;
  let seconds = 0;
  function measure(request, response, next) {
    if (request.path !== '/metrics') {
      const start = performance.now();
      response.once('finish', () => {
        count++;
        seconds += (performance.now() - start) / 1000;
      });
    }
    next();
  }

  async function expose(request, response) {
    if (
      !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(
        request.socket.remoteAddress,
      )
    ) {
      return response.status(403).end();
    }
    const worker = await redis.hgetall(key);
    const rows = [
      'uptime_http_requests_total ' + count,
      'uptime_http_request_duration_seconds_sum ' + seconds,
      'uptime_http_request_duration_seconds_count ' + count,
    ];
    for (const key of [
      'checks_success_total',
      'checks_failure_total',
      'checks_skipped_total',
      'check_jobs_completed_total',
      'check_jobs_failed_total',
      'alert_jobs_completed_total',
      'alert_jobs_failed_total',
      'check_duration_count',
      'check_duration_ms_sum',
    ]) {
      rows.push('uptime_' + key + ' ' + (Number(worker[key]) || 0));
    }
    for (const queue of queues) {
      const counts = await queue.getJobCounts(
        'waiting',
        'active',
        'delayed',
        'failed',
      );
      for (const [state, value] of Object.entries(counts))
        rows.push(
          'uptime_queue_jobs{queue="' +
            queue.name +
            '",state="' +
            state +
            '"} ' +
            value,
        );
    }
    response.type('text/plain; version=0.0.4').send(rows.join('\n') + '\n');
  }

  return { measure, expose };
}
module.exports = { createApiMetrics, createWorkerMetrics };
