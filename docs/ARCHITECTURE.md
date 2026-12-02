# Architecture

The API, worker and one-shot migration runner share a CommonJS codebase and run as separate processes. Docker's default Compose network resolves services by name. Only the API and Mailpit web UI publish host ports, both on loopback.

## State and queue ownership

- PostgreSQL owns configuration, account ownership and incident state. Monitor updates increment the revision when a field changes check behavior.
- MongoDB stores each immutable check outcome keyed by check ID. The compound monitor and logical-time index supports paginated history. The TTL index expires data 30 days after completion.
- Redis holds BullMQ schedules and operational counters. The worker reconciles schedule IDs and revisions on startup and every 30 seconds. Redis is a projection of PostgreSQL monitor configuration.
- The heartbeat, HTTP check and alert queues have separate consumers. HTTP checks use concurrency five, and email uses concurrency two.

## Processing an occurrence

BullMQ 5.81.6 generates a job ID in the form `repeat:monitor-<uuid>:<milliseconds>`. The immutable millisecond suffix supplies logical time. The existing ID helper derives a SHA-256 check ID from the monitor ID and full occurrence ID. Record execution and completion separately.

The worker rejects revision mismatches and deleted monitors before probing and rechecks inside a locked PostgreSQL transaction. When delivery repeats after MongoDB persisted telemetry, the worker reuses its canonical result. The evaluator rejects timestamps at or before the last processed occurrence. An older completion may appear in history while leaving current status unchanged. A state transition and its incident update commit together.

After commit, state changes enqueue email jobs with deterministic incident, recipient and event IDs. SMTP retries temporary errors with exponential backoff. An ambiguous SMTP acknowledgement can duplicate physical delivery. A crash between SQL commit and queue insertion can lose the alert. A future outbox would store alert intent in the SQL transaction and dispatch it separately.

## Metrics

Read `/metrics` from the API container's loopback. `uptime_http_requests_total` and the `uptime_http_request_duration_seconds` sum and count are API-local. Redis stores worker check outcome counters, check duration in milliseconds, and check and alert job completion and failure counters. Failures count attempts. `uptime_queue_jobs` exposes bounded queue and state labels. Metrics are operational signals and are independent of incident correctness.
