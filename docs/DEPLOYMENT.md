# Local production-style deployment

Use the verified release commit, a dedicated Compose project and a private
environment file outside the repository. Start from `.env.example`, replace
the PostgreSQL password and generate a fresh 32-byte random JWT key. Set SMTP
host, port, sender and TLS settings for an authorized relay. Configure
`UPTIME_PRODUCTION_ENV_FILE` with the path to the private environment file.
Supply that same file to Compose for interpolation.

```powershell
docker compose --env-file $env:UPTIME_PRODUCTION_ENV_FILE -p uptime-prod -f docker-compose.yml -f docker-compose.production.yml config --quiet
docker compose --env-file $env:UPTIME_PRODUCTION_ENV_FILE -p uptime-prod -f docker-compose.yml -f docker-compose.production.yml up -d --build --wait frontend worker
```

Use nonconflicting loopback ports when a development stack is running. Terminate
public TLS in an operator-managed reverse proxy and forward traffic to the
loopback frontend. Keep PostgreSQL, MongoDB and Redis off public networks.
Require authenticated, encrypted datastore connections if the service network
extends beyond a single trusted host. Apply network egress restrictions to
monitor and webhook traffic as a second layer of protection.

Confirm API, worker and frontend health before changing traffic. Retain the
previous images and back up the databases before migrating. Roll back binaries
only when they support the resulting schema. Restore an isolated backup and
verify it before adopting a destructive schema rollback. See [Backup and
recovery](RECOVERY.md).

Hosted TLS, production SMTP and production-scale restoration require separate
acceptance. This configuration is intended for local production-style tests.
