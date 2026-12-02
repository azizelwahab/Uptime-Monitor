# Development status

## Module 2 checkpoint

- Verified local commit: `ba6cf3a` on `main`. This workspace has no configured Git remote.
- Docker baseline: six healthy services, migration exited successfully, 101 tests passed, and lint, formatting and npm audit passed.

## Module 3 checkpoint

- Authenticated monitor CRUD, strict validation, concurrency-safe limits, configuration revisions and BullMQ reconciliation are implemented.
- Migration `004_monitor_configuration.sql` applied. Live CRUD and Redis scheduler checks passed. A restart drill confirmed that the worker restores a missing scheduler from PostgreSQL when Redis becomes ready.
- 117 Docker tests passed, including 16 Module 3 tests. Lint, formatting and both dependency audits passed. All six services were healthy.
- Files include the monitor repository, routes, validators, target validation, scheduler and integration suite. Configuration and lifecycle wiring lives in the existing API and worker startup files.
- Verified milestone `a2efe0c`.

## Module 4 checkpoint

- Scheduled checks now write canonical MongoDB telemetry and apply ordered PostgreSQL incident transitions. Email alerts go to the registered account through BullMQ and Mailpit.
- Updated the worker, API, SSRF classifier, telemetry indexes and monitoring history endpoints. Added check, incident, alert and metrics code and suites. Migration `005_incident_failure_reason.sql` preserves the reason for failure and recovery email.
- All 136 Docker tests passed. The end-to-end test covered actual scheduled execution, three failures, continued downtime, recovery, two logical emails and scoped API reads. Lint, formatting and both npm audits passed.
- A live BullMQ job showed that `prevMillis` is internal scheduler state. The worker now reads logical time from the generated occurrence ID.
- Verified milestone `d85238b`.

## Phase 1 release checkpoint

- The end-to-end test registers and logs in a user, creates a monitor through the authenticated API, processes real BullMQ occurrences, reads telemetry and incident history, rotates credentials, and logs out. The local HTTP fixture and Mailpit confirmed one logical failure email and one recovery email.
- PostgreSQL, MongoDB and Redis fixtures survived service restarts. PostgreSQL loss returned readiness 503 while liveness remained 200. The stack recovered, migration reruns applied zero SQL files, and worker heartbeat and local metrics passed. Linux Node 22.23.5 and npm 11.20.0 passed a clean install.
- The full suite passed 136 tests with zero failures. Formatting, lint and runtime/full npm audits passed. The release architecture, API, security, testing and interview guides are under `docs/`.
- No Git remote is configured. Milestones and release tags are local.
- Local release tag `v0.1.0` points to `cb7f9db`.

## Phase 2 checkpoint

- Pause and resume preserve incident history and invalidate in-flight checks through configuration revisions. Alert channels support tenant-scoped email and webhook destinations with bounded counts and secret rotation.
- Webhook delivery signs exact JSON bytes, rejects redirects, retries temporary failures, and keeps key material out of Redis. Verified delivery and retry on a controlled loopback receiver using the real alert queue. A local trusted TLS handshake returned certificate expiration, and a name mismatch was rejected.
- Migration `006_alert_delivery_and_certificates.sql` applied cleanly. Live pause, resume and webhook channel CRUD passed. The Docker suite passed 149 tests with zero failures. Lint, formatting and both audits passed.
- Changed monitor and alert routes and repositories, shared SSRF transport, check telemetry, worker delivery, migration and API/security docs.
- Verified milestone `3b51eae`, tagged locally as `v0.2.0`.

## Phase 3 and final checkpoint

- Both existing HTTP monitors and inbound heartbeat monitors were verified together. Heartbeat tokens are stored as hashes, issued once, scoped to a monitor and rotated through the authenticated API. The watchdog observes the configured interval and grace, and a valid heartbeat recovers an open incident.
- PostgreSQL hourly rollups are recomputed from indexed MongoDB telemetry in bounded batches. Analytics returns scoped UTC hours and distinguishes check success rate from incident-based availability and missing observations. Live smoke checks confirmed credential rejection, heartbeat acceptance, and automatic hourly aggregation.
- Migrations `007_heartbeat_monitors.sql`, `008_hourly_rollups.sql` and `009_incident_analytics_index.sql` added heartbeat configuration, analytics storage and a closed-incident index. Earlier migrations were preserved.
- Final Docker suite passed 153 tests with zero failures. It includes 99 unit and API tests and 54 integration tests. Lint, formatting and both npm audits passed. The six long-running services were healthy and the migration service exited with code zero.
- The final security review checked request boundaries, audience and algorithm validation, tenant scoping, credential storage, outbound TLS, SSRF, redirect rules, webhook verification, bounded work and local port exposure. Analytics now rejects fractional timestamps that JavaScript would truncate onto an hour boundary.
- Recovery drills verified graceful exit, readiness during dependency loss, persisted records after restarting the data services, scheduler restoration, and a forced worker crash. A separate test killed an isolated worker between telemetry insertion and SQL evaluation and verified one state update after the job stalled and was replayed.
- The Phase 3 release tag is `v0.3.0`. Use `git rev-parse v0.3.0^{}` for the final verified commit. The Git working directory is on `main`; no remote is configured, so all mission milestones and tags remain local.

## Remaining limitations

- A crash after committing an incident but before enqueueing its notification can lose that alert. SMTP acknowledgement failures can duplicate physical delivery.
- The local rate limit stores reset on process restart. Webhook signing keys are available to privileged database users and backups. A production deployment needs managed secrets, TLS and network egress policy.
- Rollup recomputation handles late observations within 29 days and does not bulk backfill older telemetry. When a requested hour has no observations, the API leaves its coverage visible instead of assuming uptime.
- The next operational step is to provide an existing authorized Git remote if publication is desired. Verify the checkout with `docker compose up -d --build --wait`, `docker compose exec api npm test` and `docker compose exec api npm run test:integration`. Frontend work remains outside this mission.
