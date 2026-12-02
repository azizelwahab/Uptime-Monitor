# Security controls

Inbound requests use strict Zod validation, size limits, Helmet, tenant-scoped SQL and an authentication write rate limit. Passwords use bcrypt with an explicit UTF-8 byte limit. Access tokens require HS256 and known issuer and audience. Opaque refresh tokens are stored as hashes and rotate in transactions, with family revocation on replay.

Outbound HTTP looks up all address records at connection time, rejects private or special-purpose destinations, and passes only validated addresses to the socket. Each redirect gets the same checks. HTTPS requires TLS 1.2 or above and verified certificates and cannot downgrade to HTTP. The deadline includes DNS and redirects, and the client closes responses after bounded headers without consuming bodies. Configuration validation is an early filter. The connection-time guard is the enforcement boundary.

MongoDB history first checks monitor ownership in SQL. Email messages remove query strings and credentials from displayed URLs. Metrics are served only on the API process's loopback. Local database services are reachable inside the Compose network. Use TLS and network egress controls before adapting this stack for a shared deployment.
