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

## Transactional outbox

Alert intent is captured in the same PostgreSQL transaction that opens or resolves an HTTP or heartbeat incident. A claim gets a UUID token and lease expiry. That token fences queue acknowledgement, retry and abandonment. A crash leaves the row claimed until its lease expires. Reclaiming gives it a delayed retry or marks it failed when the attempt budget is exhausted.

The dispatcher claims up to 10 rows per pass, uses 60-second leases and polls every five seconds. A configured channel must still exist, be owned by the user, match the stored revision and be enabled. The account email fallback is available only when the account has zero configured channels. A stable BullMQ job ID deduplicates replay while the original job remains in Redis. Queue acceptance and successful email or webhook delivery are distinct events. An ambiguous SMTP acknowledgement can still duplicate physical delivery. See [Backup and recovery](RECOVERY.md).

## Heartbeats and rollups

A heartbeat monitor uses the same scheduler and revision checks. At a missed deadline the watchdog can create an incident on the first miss. A valid inbound request locks the monitor by its hashed credential and advances the state timestamp before resolving any open incident. This prevents a delayed watchdog from overriding a fresh ping.

After persisting a check, the worker marks its monitor and UTC hour dirty in PostgreSQL. The rollup task selects at most 50 completed hours per sweep and locks each pending row before aggregation. A concurrent arrival waits to mark the hour again. The worker aggregates an indexed MongoDB range and upserts the SQL rollup under a unique monitor and hour key. Repeated delivery or recomputation cannot add a duplicate hour. SQL stores durable aggregate counts and response-time sums so the API can calculate weighted averages.

## Metrics

Read `/metrics` from the API container's loopback. `uptime_http_requests_total` and the `uptime_http_request_duration_seconds` sum and count are API-local. Redis stores worker check outcome counters, check duration in milliseconds, and check and alert job completion and failure counters. Failures count attempts. `uptime_queue_jobs` exposes bounded queue and state labels. Metrics are operational signals and are independent of incident correctness.
