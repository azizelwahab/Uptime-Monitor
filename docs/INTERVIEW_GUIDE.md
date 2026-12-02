# Interview guide

- **Two databases.** PostgreSQL enforces relations and keeps state changes atomic. MongoDB holds high-volume, append-only telemetry with retention. Explain how retrying between those writes uses the existing MongoDB result.
- **Work queues.** BullMQ separates requests from background work. A scheduler is one per monitor and produces immutable occurrences. PostgreSQL is authoritative so the worker repairs Redis schedules without distributed transactions. See `src/queues/monitors.js`.
- **Concurrent state changes.** A PostgreSQL row lock serializes incident evaluation. The logical occurrence time rejects stale results and preserves the newest observation. See `applyCheck` in `src/repositories/incidents.js`.
- **Idempotency.** A stable check ID keys MongoDB inserts. A partial unique SQL index caps open incidents at one per monitor. Stable alert IDs deduplicate enqueue attempts while retained. SMTP itself offers no exactly-once guarantee.
- **SSRF and DNS rebinding.** Ask what happens if a DNS answer changes between validation and connection. The actual socket uses a validated lookup, each redirect is checked, and the TLS hostname stays intact. See `publicLookup` and `safeRequest` in `src/utils/ssrf.js`.
- **Authentication.** Explain what JWT verification proves, why access tokens expire quickly, and why a replayed refresh token revokes its whole family. See `verifyAccess` and `refresh` in `src/services/auth.js`.
- **DevOps.** Readiness checks dependencies while liveness checks the process. Docker publishes only the API and Mailpit on host loopback. Worker shutdown drains active jobs before releasing shared clients. Metrics separate API-local observations from aggregate worker counters in Redis.
- **Outbox.** Explain the gap between SQL commit and Redis enqueue, and how recording an alert intent in the same transaction would make dispatch recoverable.
- **Heartbeat and analytics.** Explain why the inbound ping updates a state timestamp under lock, how an overdue watchdog differs from an HTTP failure, and why a dirty UTC hour is recomputed instead of incremented from retryable jobs.
