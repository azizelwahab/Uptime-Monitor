# LinkedIn caption

I built Uptime Monitor to make endpoint failures and missed scheduled jobs easier
to investigate. The React dashboard brings health, latency, TLS observations and
incident history into one workspace.

The reliability decision I spent the most time on was recording incident
transitions and alert intents in the same PostgreSQL transaction. A separate
BullMQ worker claims the intents and uses stable job IDs for retry and replay.
That makes a lost enqueue acknowledgement recoverable within the retention
window. Recipients should still deduplicate delivery by event ID.

The redesigned release candidate passed 235 automated tests in isolated Docker
acceptance, along with a synthetic browser workflow at six screen widths.
Screenshots use a local demo account and labelled test fixtures. I used AI
assistance for development and reviewed and verified the changes with automated
tests and the running application.

The application can be run locally. The Render link is the portfolio showcase.

[GitHub source](https://github.com/azizelwahab/Uptime-Monitor) ·
[Render showcase](https://uptime-monitor-mimv.onrender.com/)
