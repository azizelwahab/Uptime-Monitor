# Testing and troubleshooting

```sh
docker compose up -d --build --wait
docker compose ps --all
docker compose logs migrate
docker compose exec api npm test
docker compose exec api npm run test:integration
docker compose exec api npm run lint
docker compose exec api npm run format:check
docker compose exec api npm audit
docker compose exec worker node scripts/worker-health.js
```

The worker integration suite runs real BullMQ schedules, SQL transitions, MongoDB telemetry and Mailpit delivery. An injected test probe reads a loopback HTTP fixture, and separate tests exercise the production SSRF guard. Integration data uses random SQL schemas, MongoDB databases and Redis prefixes; the email fixture uses a unique recipient.

If the API is live but unready, check dependency health and the migration logs. A healthy migration container exits with code zero. If a monitor reports pending synchronization, inspect worker logs and Redis availability. A scheduler that disappears should be restored at startup or on the next successful reconciliation. Run the build with plain output to inspect npm errors; the Dockerfile pins the npm version used with the existing lockfile.

The API and worker restart automatically after process failure. Explicitly stopping a service leaves it stopped until the operator starts it again. The worker regression test terminates an isolated process after telemetry is written and verifies that a new consumer recovers the stalled job.

To inspect metrics locally, run `docker compose exec api node -e "fetch('http://127.0.0.1:3000/metrics').then(r=>r.text()).then(console.log)"`. Adjust the port when the API port differs.
