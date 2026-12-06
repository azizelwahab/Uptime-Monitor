# Uptime Monitor 1.1 launch verification

The release candidate branches from public main at `595eb10` and keeps the MIT
license history and the existing `v1.0.0` tag. The initial candidate's source
changes are `2a3ae50` for CI and `9a98662` for the application UI.

## Frontend

- Hallmark's dark-mode and layout references guided the Cobalt palette, type and
  surface separation. The local Unslop reference informed the typography,
  flatter settings and removal of the authentication gradient and status-card
  grid. Unslop is by Damir Sokolovsky, CC BY 4.0.
- Hairline Create and Adopt were inspected as illustration workflows. The
  application used the mission's hairline direction for borders and alignment.
  Astryx and 21st.dev were consulted for accessible composition and SaaS pattern
  selection. The existing React and Tailwind stack supplies the controls.
- Shared tokens apply across authentication, shell, dashboard, monitor pages,
  incidents, analytics, heartbeats and alert channels. Authentication adds a
  labelled password visibility control. Overview shows refresh time and health
  totals. Monitor and heartbeat filters are scoped to the current results page.
- No session storage, token rotation, backend API, migration, scheduling or
  notification behavior changed. The previous frontend worktree and scripts
  were preserved.

## Local verification

The isolated Compose project `uptime-phase5-8a8eeaaae4e7` passed 151 backend unit,
71 PostgreSQL/MongoDB/Redis integration and 13 frontend tests. Zero tests failed
or were skipped. Builds, migrations, health checks, Nginx configuration, lint,
format, HTTP smoke checks and both dependency audits passed. Both audits
reported zero vulnerabilities. Jest emitted a shutdown warning and exited 0.
The Vite production build reports one bundle above its size warning threshold.

Chromium used a synthetic account and verified registration, login, password
visibility, keyboard skip navigation, empty overview, HTTP monitor creation,
page filtering, check history, pause/resume, incident history, email channel
configuration, heartbeat creation and signal submission, and logout. The worker
recorded two checks during the run against the owner's portfolio endpoint. The
monitor interval was one hour. The incident and chart screenshots include
explicitly labelled synthetic fixture records. The browser test checked seven
authenticated routes at 375, 390, 768, 1024, 1440 and 1920 pixels. The run
requested reduced motion and recorded no unexpected errors or overflow.

This was targeted browser assurance. Full assistive-technology acceptance,
full WCAG conformance and a public service workflow remain unverified.

## Security and hosted CI

Refresh rotation and concurrent single-flight behavior passed the regression
suites. Tenant isolation, outbound target validation, queued payload handling,
webhook signing, error redaction and outbox retry behavior retain their existing
checks. An initial Gitleaks invocation targeted a missing ref and scanned zero
commits. The corrected invocation scanned both application changes from
`595eb10` and found zero leaks. Candidate snapshots only use synthetic data.

GitHub exposed the prior failure at Backend install. The raw job-log endpoint
required API authorization. On Linux Node 22 the bundled npm 10.9.9 reproduced
`EUSAGE` with missing scoped dependency entries. Pinning npm 11.20.0 matches
the repository's Dockerfile and preserves the tests. Both jobs on the
[application candidate run](https://github.com/azizelwahab/Uptime-Monitor/actions/runs/47642687916)
passed.

## Public portfolio and functional deployment

The Render showcase branch includes an actual dashboard screenshot, feature and
architecture details, verified test totals and deployment limitations. The
functional app requires the separate service and approved dependencies described
in [Render deployment](RENDER_DEPLOYMENT.md).

## Deliverables

- Four React/CSS files contain the visual and interaction changes.
- The GitHub workflow pins the npm version and preserves both CI jobs.
- The root and frontend manifests and lockfiles identify application version
  1.1.0.
- README, this report and Render deployment documentation describe operation,
  verification and limits.
- The `marketing/` directory includes nine screenshots, an architecture PNG,
  a seven-page LinkedIn PDF, seven LinkedIn PNGs, eight Instagram PNGs and two
  captions. The 15 slides are 1080 × 1350 and the rendered contact sheet was
  visually reviewed. No social media accounts were used.
