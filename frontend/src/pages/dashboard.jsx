import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useSession } from '../auth.jsx';
import {
  Chart,
  State,
  liveInterval,
  metric,
  useData,
  when,
} from './operations.jsx';
import {
  certificateState,
  completedHour,
  coverageWindow,
  dashboardWindows,
  heartbeatWindowSeconds,
  hourlySamples,
  monitorHealth,
  summarizeMonitors,
} from './dashboard-data.js';
import { useQuery } from '@tanstack/react-query';

const statusLabels = {
  up: 'Operational',
  failing: 'Failing',
  down: 'Down',
  paused: 'Paused',
  unknown: 'Unknown',
};
const statusTone = {
  up: 'success',
  failing: 'warning',
  down: 'error',
  paused: 'warning',
};
const monitorPath = (id) => '/monitors/' + encodeURIComponent(id);

async function loadMonitors(api, signal) {
  const monitors = new Map();
  let offset = 0;
  do {
    const page = await api('/monitors?limit=100&offset=' + offset, { signal });
    for (const monitor of page.monitors) monitors.set(monitor.id, monitor);
    offset = page.nextOffset;
  } while (offset != null);
  return [...monitors.values()];
}

function Status({ monitor }) {
  const health = monitorHealth(monitor);
  const label = Object.hasOwn(statusLabels, health)
    ? statusLabels[health]
    : statusLabels.unknown;
  return <span className={'badge ' + (statusTone[health] ?? '')}>{label}</span>;
}

function StatusSummary({ monitors }) {
  const counts = summarizeMonitors(monitors);
  return (
    <dl aria-label="Monitor totals" className="status-summary">
      {[['total', 'Total monitors'], ...Object.entries(statusLabels)].map(
        ([key, label]) => (
          <div key={key}>
            <dt className="muted text-sm">{label}</dt>
            <dd
              className={
                'mt-2 text-2xl font-semibold tabular-nums ' +
                (statusTone[key] ?? '')
              }
            >
              {counts[key]}
            </dd>
          </div>
        ),
      )}
    </dl>
  );
}

function MonitorRows({ rows, title, href, empty, details }) {
  return (
    <section className="panel">
      <header className="section-header mb-2">
        <h2>{title}</h2>
        <Link className="text-sm" to={href}>
          View {title.toLowerCase()}
        </Link>
      </header>
      {rows.length ? (
        <ul className="max-h-64 divide-y divide-slate-700 overflow-auto">
          {rows.map((monitor) => (
            <li
              key={monitor.id}
              className="flex flex-wrap items-center justify-between gap-2 py-3"
            >
              <div className="min-w-0">
                <Link
                  className="break-all font-medium"
                  to={monitorPath(monitor.id)}
                >
                  {monitor.name}
                </Link>
                <p className="muted text-xs">{details(monitor)}</p>
              </div>
              <Status monitor={monitor} />
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted py-3 text-sm">{empty}</p>
      )}
    </section>
  );
}

function MonitorObservations({ monitors }) {
  return (
    <div className="grid min-w-0 gap-4 xl:grid-cols-2">
      <MonitorRows
        rows={monitors.filter((monitor) => monitor.url?.startsWith('https:'))}
        title="SSL certificates"
        href="/monitors"
        empty="No HTTPS monitors configured."
        details={(monitor) =>
          certificateState(monitor) +
          (monitor.certificateExpiresAt
            ? ' · Expires ' + when(monitor.certificateExpiresAt)
            : '')
        }
      />
      <MonitorRows
        rows={monitors.filter((monitor) => monitor.kind === 'heartbeat')}
        title="Heartbeats"
        href="/heartbeats"
        empty="No heartbeat monitors configured."
        details={(monitor) =>
          (monitor.lastHeartbeatAt
            ? 'Last ping ' + when(monitor.lastHeartbeatAt)
            : 'No heartbeat received') +
          ' · Window ' +
          heartbeatWindowSeconds(monitor) +
          ' s'
        }
      />
    </div>
  );
}

function ActivityPanel({ id, kind, title, children, link, empty }) {
  const query = useData(
    [kind, 'overview', id],
    monitorPath(id) + '/' + kind + '?limit=5',
    true,
    liveInterval,
  );
  const rows = query.data?.[kind] ?? [];
  return (
    <section className="panel">
      <header className="section-header mb-2">
        <h2>{title}</h2>
        <Link className="text-sm" to={link}>
          Full {kind === 'checks' ? 'check history' : 'incident history'}
        </Link>
      </header>
      <State query={query} empty={!rows.length && empty}>
        <ul className="divide-y divide-slate-700">{rows.map(children)}</ul>
      </State>
    </section>
  );
}

function History({ id }) {
  return (
    <div className="grid min-w-0 gap-4 xl:grid-cols-2">
      <ActivityPanel
        id={id}
        kind="checks"
        title="Recent monitoring activity"
        link={monitorPath(id)}
        empty="No recent checks recorded."
      >
        {(check) => (
          <li
            key={check.checkId}
            className="flex flex-wrap items-center justify-between gap-2 py-3 text-sm"
          >
            <time dateTime={check.scheduledAt}>{when(check.scheduledAt)}</time>
            <span className="muted">{metric(check.durationMs, ' ms')}</span>
            <span className={'badge ' + (check.success ? 'up' : 'down')}>
              {check.success ? 'Passed' : 'Failed'}
            </span>
          </li>
        )}
      </ActivityPanel>
      <ActivityPanel
        id={id}
        kind="incidents"
        title="Recent incidents"
        link={'/incidents?monitor=' + encodeURIComponent(id)}
        empty="No incidents recorded."
      >
        {(incident) => (
          <li
            key={incident.id}
            className="flex flex-wrap items-center justify-between gap-2 py-3 text-sm"
          >
            <div>
              <p className="capitalize">
                {incident.failure?.replaceAll('_', ' ') ??
                  'Unspecified failure'}
              </p>
              <time className="muted text-xs" dateTime={incident.openedAt}>
                {when(incident.openedAt)}
              </time>
            </div>
            <span className={'badge ' + (incident.resolvedAt ? 'up' : 'down')}>
              {incident.resolvedAt ? 'Resolved' : 'Open'}
            </span>
          </li>
        )}
      </ActivityPanel>
    </div>
  );
}

function MonitorAnalytics({ id, asOf }) {
  const [windowHours, setWindowHours] = useState(24);
  const range = coverageWindow(windowHours, completedHour(asOf));
  const query = useData(
    ['analytics', id, range.start, range.end],
    monitorPath(id) + '/analytics?' + new URLSearchParams(range),
  );
  const { summary, hours = [], start, end } = query.data ?? {};
  const chartHours = summary ? hourlySamples(hours, start, end) : [];
  return (
    <section className="panel grid gap-4">
      <header className="section-header">
        <div>
          <h2>Historical analytics</h2>
          <p className="muted text-sm">Completed UTC hours</p>
        </div>
        <div
          role="group"
          aria-label="Analytics time window"
          className="flex flex-wrap gap-2"
        >
          {dashboardWindows.map(({ label, name, hours }) => (
            <button
              type="button"
              className={'btn ' + (windowHours === hours ? 'btn-primary' : '')}
              key={hours}
              aria-label={name}
              aria-pressed={windowHours === hours}
              onClick={() => setWindowHours(hours)}
            >
              {label}
            </button>
          ))}
        </div>
      </header>
      <State query={query}>
        {summary && (
          <>
            <dl className="grid gap-4 sm:grid-cols-3">
              <div>
                <dt className="muted text-sm">Successful checks</dt>
                <dd className="text-xl font-semibold">
                  {metric(summary.successPercentage, '%')}
                </dd>
                <dd className="muted text-xs">
                  {summary.completed
                    ? summary.successful +
                      ' of ' +
                      summary.completed +
                      ' recorded checks'
                    : 'No recorded checks'}
                </dd>
              </div>
              <div>
                <dt className="muted text-sm">Average response</dt>
                <dd className="text-xl font-semibold">
                  {metric(summary.averageResponseMs, ' ms')}
                </dd>
              </div>
              <div>
                <dt className="muted text-sm">Observed hours</dt>
                <dd className="text-xl font-semibold">
                  {summary.observedHours} of {windowHours}
                </dd>
              </div>
            </dl>
            <div className="grid min-w-0 gap-4 xl:grid-cols-2">
              <div className="min-w-0">
                <h3>Check success rate</h3>
                <Chart
                  hours={chartHours}
                  label="Successful checks"
                  keyName="successPercentage"
                  unit="%"
                  ceiling={100}
                  exactValues={false}
                />
              </div>
              <div className="min-w-0">
                <h3>Response time</h3>
                <Chart
                  hours={chartHours}
                  label="Response time"
                  keyName="averageResponseMs"
                  unit=" ms"
                  exactValues={false}
                />
              </div>
            </div>
            <Link
              className="w-fit text-sm"
              to={'/analytics?monitor=' + encodeURIComponent(id)}
            >
              View hourly values
            </Link>
          </>
        )}
      </State>
    </section>
  );
}

export function DashboardPage() {
  const { api } = useSession();
  const [selected, setSelected] = useState('');
  const query = useQuery({
    queryKey: ['monitors', 'overview'],
    queryFn: ({ signal }) => loadMonitors(api, signal),
    refetchInterval: liveInterval,
  });
  const monitors = query.data ?? [];
  const monitor = monitors.find(({ id }) => id === selected) ?? monitors[0];
  return (
    <div className="page">
      <header className="page-header">
        <div>
          <h1>Overview</h1>
          {query.dataUpdatedAt > 0 && (
            <p className="muted small">
              {query.isFetching ? 'Refreshing…' : 'Last refreshed '}
              {!query.isFetching && (
                <time dateTime={new Date(query.dataUpdatedAt).toISOString()}>
                  {new Date(query.dataUpdatedAt).toLocaleTimeString()}
                </time>
              )}
            </p>
          )}
        </div>
        <Link className="btn btn-primary" to="/monitors">
          Manage monitors
        </Link>
      </header>
      <State query={query}>
        <StatusSummary monitors={monitors} />
        {monitor ? (
          <>
            <MonitorObservations monitors={monitors} />
            <section className="panel">
              <label className="field max-w-md">
                Monitor to inspect
                <select
                  value={monitor.id}
                  onChange={(event) => setSelected(event.target.value)}
                >
                  {monitors.map(({ id, name }) => (
                    <option key={id} value={id}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
            </section>
            <MonitorAnalytics
              key={monitor.id}
              id={monitor.id}
              asOf={query.dataUpdatedAt}
            />
            <History id={monitor.id} />
          </>
        ) : (
          <section className="panel">
            <h2>No monitors yet</h2>
            <p className="muted">
              Add an HTTP monitor or heartbeat to start collecting checks and
              incident history.
            </p>
          </section>
        )}
      </State>
    </div>
  );
}
