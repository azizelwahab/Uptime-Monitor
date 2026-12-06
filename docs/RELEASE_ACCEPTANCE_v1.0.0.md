# Uptime Monitor v1.0.0 - Release Acceptance

Date: 2026-12-06

Status: VERIFIED LOCAL RELEASE

## Verified results

- Application code: f9e1555
- Tested release candidate: 985bafb
- Backend unit tests: 151 passed
- Backend integration tests: 71 passed
- Frontend tests: 13 passed
- Total automated tests: 235 passed
- Failed or skipped tests: 0
- Both npm audits: zero reported vulnerabilities
- Docker builds, migrations and readiness: passed
- Browser acceptance: passed within documented scope
- Security review and final application delta: reviewed

## Live worker restart and replay

Project: uptime-replay-1480f6ca8ea4

- Lost acknowledgement: dispatched after 2 attempts
- Pending notification: dispatched after 1 attempt
- Both BullMQ jobs completed
- Mailpit received one matching email per fixture
- Duplicate fixture emails: 0
- Isolated worker restart: passed
- Isolated containers stopped successfully

The previous Phase 5 pending acceptance verdict is
superseded by this acceptance record.

## Documented limitations and deferrals

- Exactly-once notification delivery is not guaranteed.
- Extended sustained-load profiling remains deferred.
- Dedicated assistive-technology testing remains deferred.
- Hosted CI, production SMTP and hosted TLS remain unverified.
- Public deployment is not claimed.
- Earlier release tags remain preserved.
