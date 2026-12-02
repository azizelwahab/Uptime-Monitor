# API overview

The local API is available at `http://127.0.0.1:3000`.

1. POST `/api/v1/auth/register` with `{"email":"learner@example.test","password":"a local example password"}`.
2. POST the same credentials to `/api/v1/auth/login`. Save the returned access and refresh tokens securely.
3. Send `Authorization: Bearer <accessToken>` to `GET /api/v1/auth/me` or a monitor endpoint.
4. POST a monitor to `/api/v1/monitors` with `{"name":"Home page","url":"https://example.org/","intervalSeconds":60,"timeoutMs":3000,"expectedStatus":200}`. Only submit a target you intend to monitor. The service resolves the hostname and starts network checks once scheduled.
5. POST `{"refreshToken":"<token>"}` to `/api/v1/auth/refresh` to rotate the session, or to `/api/v1/auth/logout` to revoke it.

Use GET on the monitor collection to list monitors. GET, PATCH and DELETE on `/api/v1/monitors/:id` operate on one monitor. Use GET on the same path followed by `/checks` or `/incidents` for history. Lists accept a bounded `limit` and `offset`, and return `nextOffset` while more results remain within the pagination window. History includes the current status. A missing ID or one belonging to another account returns 404.

`schedulerSync: "pending"` indicates that PostgreSQL saved the mutation and the worker will reconcile Redis. `GET /health/live` reports process health, and `GET /health/ready` checks dependencies. See the [README](../README.md) for status codes and field defaults.
