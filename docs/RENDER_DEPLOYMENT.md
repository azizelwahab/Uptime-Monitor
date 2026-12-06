# Render deployment status

The existing Render service is a static portfolio showcase. A functional hosted
deployment requires a web process, BullMQ worker, PostgreSQL, MongoDB, Redis and
email transport. The supported local stack supplies those services through
Docker Compose. See [deployment setup](DEPLOYMENT.md) for the local stack.

| Dependency       | Free-tier finding                                                                                                                                                                      | Deployment requirement                                                                                                                                                                    |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Frontend and API | Render offers free web services with idle spin-down and a dynamic port. The current Nginx configuration uses Docker's internal resolver.                                               | Serve the built frontend and API under one HTTPS origin. Bind to `0.0.0.0:$PORT` and verify both health endpoints.                                                                        |
| Worker           | Render's separate background worker is outside its free service types. A worker inside an idle-sleeping web service also stops checking and processing alerts when the service sleeps. | A limited demo needs supervised API and worker processes, signal forwarding, graceful drain, and worker-aware readiness. Verify restart and reconciliation before offering public access. |
| PostgreSQL       | Render Free Postgres expires after 30 days.                                                                                                                                            | Verify persistence, migration permissions and backups. Set an expiration owner or choose a suitable persistent plan with explicit approval.                                               |
| MongoDB          | Atlas Free clusters are available, subject to capacity, activity and access-list limits.                                                                                               | The current environment schema accepts `mongodb:` only. Verify a supported TLS-authenticated URI or explicitly add and test SRV support.                                                  |
| Redis            | Render Free Key Value lacks persistence.                                                                                                                                               | Verify an authenticated BullMQ-compatible Redis with TLS where needed, persistence and `noeviction`. Losing queue data after an intent is marked dispatched can require recovery.         |
| Email            | Render Free blocks outbound SMTP ports 25, 465 and 587. The current transport does not accept SMTP authentication settings.                                                            | Verify an explicitly authorized transport on a supported port or implement and test a legitimate HTTPS email provider.                                                                    |

Before opening a demo to the public, verify reverse-proxy client attribution,
global and per-account abuse limits, demo enrollment, outbound request restrictions,
private or restricted database networking and receipt of synthetic notifications.
Keep the current application session and tenant-isolation rules. Verify the
approved plan, secrets and connectivity for each dependency in the owner’s
provider dashboards before provisioning. Credentials belong in provider secret
settings. Preserve the existing showcase service and create a separate demo
service or deploy branch.

No approved Render deployment credentials or independently verified dependency
plans were available for this run. The free sleep rule also prevents continuous
monitoring. A separate limited demo remains possible after the dependency,
transport and public registration gates are satisfied.

Sources: [Render free instances](https://render.com/docs/free),
[Blueprint specification](https://render.com/docs/blueprint-spec),
[Render web services](https://render.com/docs/web-services),
[Render deploys](https://render.com/docs/deploys) and
[Atlas Free cluster limits](https://www.mongodb.com/docs/atlas/reference/free-shared-limitations/).
