# Security controls

Inbound requests use strict Zod validation, size limits, Helmet, tenant-scoped SQL and an authentication write rate limit. Passwords use bcrypt with an explicit UTF-8 byte limit. Access tokens require HS256 and known issuer and audience. Opaque refresh tokens are stored as hashes and rotate in transactions, with family revocation on replay.

Outbound HTTP looks up all address records at connection time, rejects private or special-purpose destinations, and passes only validated addresses to the socket. Each redirect gets the same checks. HTTPS requires TLS 1.2 or above and verified certificates and cannot downgrade to HTTP. The deadline includes DNS and redirects, and the client closes responses after bounded headers without consuming bodies. Configuration validation is an early filter. The connection-time guard is the enforcement boundary.

MongoDB history first checks monitor ownership in SQL. Email messages remove query strings and credentials from displayed URLs. Metrics are served only on the API process's loopback. Local database services are reachable inside the Compose network. Use TLS and network egress controls before adapting this stack for a shared deployment.

Webhook signing keys are visible only when generated or rotated. Queue jobs carry channel references and revisions, and the worker retrieves the key from PostgreSQL at delivery. Keys are stored in the local database and are accessible to privileged database users and backups. Webhooks share the connection-time SSRF and TLS controls, cap payloads at 8 KiB, close after bounded response headers, and never follow redirects.

Heartbeat credentials are separate random tokens and are stored as hashes. The receiver accepts them only in the authorization header, limits request frequency, and requires a matching monitor ID and hash. Analytics ranges are bounded and owner-scoped, and the worker uses indexed telemetry ranges and bounded pending batches.
