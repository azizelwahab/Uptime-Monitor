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
- Next task is Phase 3. Add heartbeat credentials and the watchdog before building UTC hourly rollups and analytics.
