# API overview

The local API is available at `http://127.0.0.1:3000`.

1. POST `/api/v1/auth/register` with `{"email":"learner@example.test","password":"a local example password"}`.
2. POST the same credentials to `/api/v1/auth/login`. Save the returned access and refresh tokens securely.
3. Send `Authorization: Bearer <accessToken>` to `GET /api/v1/auth/me` or a monitor endpoint.
4. POST a monitor to `/api/v1/monitors` with `{"name":"Home page","url":"https://example.org/","intervalSeconds":60,"timeoutMs":3000,"expectedStatus":200}`. Only submit a target you intend to monitor. The service resolves the hostname and starts network checks once scheduled.
5. POST `{"refreshToken":"<token>"}` to `/api/v1/auth/refresh` to rotate the session, or to `/api/v1/auth/logout` to revoke it.

Use GET on the monitor collection to list monitors. GET, PATCH and DELETE on `/api/v1/monitors/:id` operate on one monitor. Use GET on the same path followed by `/checks` or `/incidents` for history. Lists accept a bounded `limit` and `offset`, and return `nextOffset` while more results remain within the pagination window. History includes the current status. A missing ID or one belonging to another account returns 404.

`schedulerSync: "pending"` indicates that PostgreSQL saved the mutation and the worker will reconcile Redis. `GET /health/live` reports process health, and `GET /health/ready` checks dependencies. See the [README](../README.md) for status codes and field defaults.

## Pause and resume

POST `/api/v1/monitors/:id/pause` or `/api/v1/monitors/:id/resume` without a body. Both are idempotent and return the monitor and scheduler sync state. Pause preserves current health, telemetry and any open incident. Resume keeps that history and a subsequent successful check resolves an open incident. In-flight work from an earlier revision can leave telemetry but cannot change the paused or resumed monitor's health.

HTTPS monitor details include the last verified certificate's expiration, hostname and remaining seconds. A certificate verification failure records an error code. A secure redirect can make the observed certificate hostname differ from the original target. HTTP monitors have no certificate observation.

## Alert channels

Use POST and paginated GET on `/api/v1/alert-channels`. Use GET, PATCH or DELETE with `/:id`. Creation accepts `kind` (`email` or `webhook`), `destination` and optional `enabled`. PATCH accepts `destination`, `enabled` and `rotateSecret: true` for a webhook. The signing secret is returned only on issuance. Use the raw string as the HMAC key. If no channels exist, the account email receives alerts. Once configured, only enabled channels receive them.

Webhook destinations must be public HTTP or HTTPS URLs without credentials or query strings. Delivery never follows redirects. Channel changes invalidate pending jobs for the older revision. A request already in flight may still complete.

### Webhook signature verification

Signatures use HMAC-SHA256 over the ASCII delivery timestamp in Unix seconds, a literal dot, and the exact raw JSON request bytes. The headers are `X-Uptime-Timestamp` and `X-Uptime-Signature`. Verify the original request bytes before parsing JSON. Keep a durable, receiver-side record of processed `eventId` values so a retry cannot repeat the action, especially within the allowed time window.

```js
const { createHmac, timingSafeEqual } = require('node:crypto');

function verify(secret, timestamp, signature, rawBody) {
  if (!/^\d{1,12}$/.test(timestamp) || !/^v1=[0-9a-f]{64}$/.test(signature))
    return false;
  if (Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > 300)
    return false;
  const expected = createHmac('sha256', secret)
    .update(timestamp + '.')
    .update(rawBody)
    .digest();
  return timingSafeEqual(expected, Buffer.from(signature.slice(3), 'hex'));
}
```

## Inbound heartbeat monitors

POST `/api/v1/monitors/heartbeat` with the JWT and a JSON object such as `{"name":"Nightly task","intervalSeconds":300,"graceSeconds":60}`. Save the returned `heartbeatToken` immediately. PATCH `/api/v1/monitors/:id/heartbeat` to change settings, or POST `/api/v1/monitors/:id/heartbeat/rotate` to replace the token. General monitor list, get, pause, resume and delete work for both monitor kinds.

The sender posts to `/api/v1/heartbeats/:id` with `Authorization: Bearer <heartbeatToken>`. A valid request returns 204. The receiver coalesces calls that arrive within one second and ignores valid calls while paused. The token never appears in routine monitor responses.

The watchdog runs at the expected interval, capped at 60 seconds. It opens one incident when an occurrence reaches the last accepted heartbeat time plus the interval and grace. Before the initial deadline a monitor can remain `unknown`. A new valid heartbeat resolves an open incident immediately. Resume or a timing change starts a fresh grace window and invalidates old watchdog jobs. HTTP monitors retain the three-consecutive-failure rule.

## Hourly analytics

GET `/api/v1/monitors/:id/analytics?start=2026-12-01T00:00:00Z&end=2026-12-02T00:00:00Z` returns completed UTC hours and a scoped summary. The range is start-inclusive and end-exclusive, spans at most 31 days, and ends at or before the last completed hour. Hours may take a worker sweep to appear.

- `successPercentage` measures successful observations divided by completed checks. A heartbeat watchdog observation counts as a check. Inbound receipt alone changes health and does not add a check.
- Response-time averages are weighted by the number of HTTP duration samples. A heartbeat-only hour has null duration statistics.
- `recordedDowntimeSeconds` measures incident overlap with the requested range. `incidentBasedAvailabilityPercentage` is an estimate based on those incidents and is null when any requested hour has no observations.
- Empty windows return no hourly rows and a null successful-check percentage. Late telemetry marks its original hour for recomputation within 29 days. Existing hours before the rollout are not bulk backfilled.
