# Uptime Monitor

Uptime Monitor is a self-hosted application for checking HTTP endpoints and
scheduled jobs. Its dashboard brings monitor health, incident history, TLS
observations and latency trends into one workspace. The API manages accounts
and monitors. A separate BullMQ worker checks endpoints and delivers
notifications through a transactional outbox.

![Uptime Monitor overview with a synthetic account and historical fixtures](marketing/screenshots/dashboard.png)

The [Render portfolio showcase](https://uptime-monitor-mimv.onrender.com/)
contains screenshots and implementation details. Run the functional application
locally using Docker Compose. The hosted service evaluation is documented in
[Render deployment](docs/RENDER_DEPLOYMENT.md).

## Architecture

```mermaid
flowchart LR
    Client[React dashboard] --> API[Express API]
    API --> PG[(PostgreSQL)]
    API --> Redis[(Redis and BullMQ)]
    API --> Mongo[(MongoDB)]
    Redis --> Worker
    Worker --> Target[Public HTTP target]
    Worker --> PG
    Worker --> Mongo
    Worker --> Redis
    Worker --> Delivery[Email or signed webhook]
```

- The Express 5 API exposes `GET /health/live` and `GET /health/ready`. Readiness checks PostgreSQL, MongoDB, Redis and Mailpit SMTP.
- The separate BullMQ worker consumes a heartbeat created with the Job Schedulers API. The worker health check verifies recent job processing. The Compose stack runs one worker replica.
- PostgreSQL 16 stores relational state using raw SQL and `pg`. MongoDB 7 stores check telemetry. Redis 7 backs BullMQ. Mailpit captures development email locally.
- The code uses JavaScript and CommonJS, Zod for environment and request validation, Helmet for HTTP security headers, bcrypt and JWT for authentication, Jest and Supertest for tests, and ESLint and Prettier for code quality. Docker Compose runs the local services.

## Setup

Use Node.js 22.13+ on the Node 22 line, or Node 24 and above, with npm
11.20.0. Running the service stack requires Docker with the Compose plugin.

Start the local web app with `docker compose up -d --build --wait frontend worker`
and open [http://127.0.0.1:8080](http://127.0.0.1:8080). The browser keeps both
session tokens in memory. Reloading or closing the tab requires signing in
again.

1. From the workspace, enter `uptime-monitor`.
2. Copy `.env.example` to `.env` using `Copy-Item .env.example .env` in PowerShell or `cp .env.example .env` in a POSIX shell.
3. Run the following.

```sh
npm ci
docker compose config --quiet
docker compose up -d --build --wait
docker compose ps --all
docker compose logs migrate
```

This repository uses the [MIT license](LICENSE).

Open `http://127.0.0.1:3000/health/live` and `http://127.0.0.1:3000/health/ready`. The Mailpit UI is at `http://127.0.0.1:8025`. Run `docker compose down` to stop the stack and retain database volumes. The first build downloads packages and images. The running stack requires no hosted services.

## Environment variables

| Variables                                                                | Purpose                                                                                                                                                                        |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `NODE_ENV`, `HOST`, `PORT`                                               | Runtime mode, listen address and API port. Host runs default to loopback. Compose listens on all container interfaces and publishes only to host loopback.                     |
| `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB`                      | Compose database bootstrap settings. If you change them, use URL-safe values for Compose URL interpolation. An initialized PostgreSQL volume retains its existing credentials. |
| `DATABASE_URL`, `MONGODB_URL`, `MONGODB_DB`, `REDIS_URL`                 | Service connection settings. Compose supplies internal service hosts for the URLs.                                                                                             |
| `JWT_SECRET`, `JWT_EXPIRES_SECONDS`, `REFRESH_TOKEN_EXPIRES_SECONDS`     | Signing key and token lifetimes in seconds. Generate a production key with the command below.                                                                                  |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_FROM`                     | SMTP connection and sender settings. Compose uses Mailpit's internal listener at `mailpit:1025` without implicit TLS.                                                          |
| `MAX_MONITORS_PER_USER`, `MIN_CHECK_INTERVAL_SECONDS`, `HTTP_TIMEOUT_MS` | Monitor limits for later use and total HTTP deadline for callers of the outbound helper.                                                                                       |

```sh
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"
```

Keep the generated key in your local environment or `.env`. Production mode requires a 32-byte key encoded as hex or base64url and rejects the development key and low-diversity strings. Use the generator to obtain actual entropy.

## Authentication

| Method and path              | Input                                 | Success response                                                 |
| ---------------------------- | ------------------------------------- | ---------------------------------------------------------------- |
| `POST /api/v1/auth/register` | JSON with `email` and `password`      | `201` with `{ user }`                                            |
| `POST /api/v1/auth/login`    | JSON with `email` and `password`      | `200` with `{ accessToken, refreshToken, tokenType, expiresIn }` |
| `POST /api/v1/auth/refresh`  | JSON with `refreshToken`              | `200` with a new access token and refresh token                  |
| `POST /api/v1/auth/logout`   | JSON with `refreshToken`              | `204` after revoking the associated session family               |
| `GET /api/v1/auth/me`        | `Authorization: Bearer <accessToken>` | `200` with the authenticated user's `{ user }`                   |

User responses contain `id`, `email`, and `createdAt`. Registration requires at least 12 characters and both credential endpoints enforce bcrypt's 72-byte limit. Login returns the same `401` for an unknown email and an incorrect password. Auth responses use `Cache-Control: no-store` and error responses use `{ error: { code, message } }`.

Access tokens use HS256 and default to 900 seconds. `JWT_EXPIRES_SECONDS` accepts a shorter lifetime. Refresh tokens are random, opaque, and stored as SHA-256 hashes. Each successful rotation replaces the refresh token and starts a new refresh expiry interval. Send each refresh token once and replace it client-side with the returned value. Reusing a rotated or revoked token invalidates the entire login session, including any successor already issued. Other login sessions stay valid. Logout is idempotent. Already-issued access tokens remain valid until they expire.

Authentication writes share a 30-request, 15-minute per-IP limit in the API process. The limit resets on process restart. The local Compose API uses HTTP on loopback. Use HTTPS for authentication traffic outside that environment.

## Monitors

All monitor requests use an access token in the `Authorization` header. Create a monitor with `POST /api/v1/monitors` and a JSON object containing `name`, `url` and `intervalSeconds`. Optional fields are `timeoutMs` and `expectedStatus` (default 200). The timeout must be shorter than the interval. The API checks that every resolved IP is public before accepting a hostname.

`GET /api/v1/monitors` accepts `limit` (1–100) and `offset` (0–10,000) and returns `monitors` and `nextOffset`. Use `GET`, `PATCH` or `DELETE` on `/api/v1/monitors/:id` for an individual monitor. PATCH accepts the same configuration fields as POST. Monitor responses include health status and timestamps. New monitors start as `unknown`.

PostgreSQL saves each write before Redis synchronization. A successful create returns `201`, and update and delete return `200`. Each response includes `schedulerSync: "synced"` or `"pending"`. Pending means the write persisted and the worker will retry synchronization. The worker reconciles at startup and every 30 seconds. It restores missing schedules, removes orphan schedules, and corrects outdated configuration. Each scheduler carries only the monitor ID and revision. BullMQ owns occurrence IDs.

Read histories at `GET /api/v1/monitors/:id/checks` and `GET /api/v1/monitors/:id/incidents`. Both are authenticated and scoped to the monitor owner. They return the monitor's current status, the requested history, and `nextOffset`.

## Incidents and alerts

A successful check sets the status to `up`. The first and second consecutive failures set `failing`. The third marks the monitor `down`, opens one incident, and queues a failure alert. Further failures keep the same incident open. Recovery resolves an open incident, queues a recovery alert, and clears the failure count. By default, the account email receives alerts through Mailpit. Authenticated users can configure email or signed webhook channels under `/api/v1/alert-channels`. Set `MAX_ALERT_CHANNELS_PER_USER` to adjust the default limit of ten.

Logical scheduler time orders incident state. Overlapping checks can finish in any order. MongoDB stores both results, but only an outcome newer than the last applied logical check can change health. Retries use the first telemetry result persisted for the occurrence.

## Migrations and checks

Compose runs the one-shot `migrate` service before starting the API and worker. Each SQL file is applied in a transaction under a PostgreSQL advisory lock and recorded in `schema_migrations`. The runner then ensures MongoDB's unique check ID and 30-day TTL indexes. Retrying after a MongoDB error skips SQL migrations already committed.

```sh
docker compose run --rm migrate
docker compose run --rm migrate
npm run lint
npm run format:check
npm test
docker compose run --rm api npm run test:integration
docker compose exec worker node scripts/worker-health.js
```

The second migration run should report an empty list of applied SQL files. The infrastructure and authentication suites use the local Compose services and clean up their test fixtures. The default suite uses test doubles and local sockets. For native services, point the sample settings at your local instances and use `npm run migrate`, `npm start`, `npm run worker`, and `npm run test:integration`.

## Security and data integrity

- `safeRequest` accepts HTTP and HTTPS URLs without credentials. It rejects non-public IPs and localhost and checks every DNS answer through the lookup used by the connecting socket. A mixed public/private answer fails. Redirects get the same checks, with a five-hop limit and one deadline for the request chain. HTTPS requires TLS 1.2 or later and verifies the certificate chain and hostname. HTTPS-to-HTTP redirects are rejected. Each response has a 16 KiB header limit, and the connection is closed after the headers arrive without consuming the body.
- The databases and SMTP socket stay on the Compose network. Use this configuration locally. The Compose MongoDB and Redis instances rely on local network isolation.
- `appendCheckResult` inserts immutable telemetry through the application repository and treats a duplicate check ID as already recorded. TTL removal is asynchronous. Direct database users retain ordinary write privileges in the local deployment.
- `scheduledCheckId` takes the monitor ID and the immutable BullMQ scheduler occurrence ID, typically `job.id`. BullMQ generates its own scheduler IDs. The application derives its own colon-free identifier for storage. `incidentAlertJobId` hashes the incident, channel and failure or recovery event into a colon-free custom alert job ID.
- PostgreSQL's partial unique index permits one open incident per monitor. Monitor state includes the last processed occurrence and check timestamp. Authentication uses the existing case-insensitive email index and refresh-token schema. Rotation and logout acquire the same user-row lock. Replay detection commits family revocation before returning `401`.
- API shutdown stops accepting requests and gives open HTTP connections five seconds to drain before closing them and releasing service clients. Jest-specific overrides pin patched `glob` and `minimatch` versions pending compatible upstream dependency updates.

## Known limitations

The Phase 5 candidate records alert intents in the incident transaction. A worker claims them with expiring PostgreSQL leases and uses stable BullMQ job IDs to deduplicate retries while Redis retains the original job. Queue acceptance is distinct from delivery. An ambiguous SMTP acknowledgement or loss of Redis data can still require operator investigation.

Application-level IP checks cannot account for every deployment's routing. Use network-level egress controls if deploying outside this local setup. The heartbeat setup is intended for a single worker in the local stack.

## Further reading and troubleshooting

See [local production-style deployment](docs/DEPLOYMENT.md), [backup and recovery](docs/RECOVERY.md), and the [Phase 5 execution report](docs/PHASE5_EXECUTION_REPORT.txt) for candidate evidence and remaining release gates.

- [Architecture and worker behavior](docs/ARCHITECTURE.md)
- [API requests and responses](docs/API.md)
- [Security controls](docs/SECURITY.md)
- [Testing and troubleshooting](docs/TESTING.md)
- [Interview guide](docs/INTERVIEW_GUIDE.md)
- [Development status](docs/DEVELOPMENT_STATUS.md)

The monitor API supports pause, resume, certificate information, inbound heartbeat monitors, and UTC hourly analytics. The API guide explains watchdog deadlines, credential rotation and the difference between check success rate and incident-based availability.

## References

- [BullMQ Job Schedulers](https://docs.bullmq.io/guide/job-schedulers/)
- [MongoDB driver compatibility](https://www.mongodb.com/docs/drivers/compatibility/)
- [Mailpit health checks](https://mailpit.axllent.org/docs/integration/healthcheck/)
