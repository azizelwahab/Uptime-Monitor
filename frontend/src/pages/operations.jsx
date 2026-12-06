import { useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Link,
  useLocation,
  useNavigate,
  useParams,
  useSearchParams,
} from 'react-router-dom';
import {
  Activity,
  ArrowLeft,
  Bell,
  ChartNoAxesCombined,
  ChevronLeft,
  ChevronRight,
  Clock3,
  Globe2,
  HeartPulse,
  Shield,
  TriangleAlert,
} from 'lucide-react';
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { useSession } from '../auth.jsx';

const pageSize = 20;
export const liveInterval = 15000;
const hour = 3_600_000;
const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
const date = new Intl.DateTimeFormat(undefined, {
  dateStyle: 'medium',
  timeStyle: 'short',
});
const utcHour = (value) =>
  new Date(value).toISOString().slice(0, 13) + ':00 UTC';
export const when = (value) =>
  value ? date.format(new Date(value)) : 'Unavailable';
export const metric = (value, unit = '') =>
  value == null ? 'Unavailable' : number.format(value) + unit;
const words = (value) => value?.replaceAll('_', ' ') || 'Unspecified';

function Header({ eyebrow = 'Operations', title, children, action }) {
  return (
    <header className="flex flex-wrap items-end justify-between gap-4">
      <div>
        <p className="muted mb-2 text-xs font-semibold uppercase tracking-widest">
          {eyebrow}
        </p>
        <h1 className="m-0 text-3xl font-semibold tracking-tight">{title}</h1>
        {children && <p className="muted mt-2 max-w-2xl text-sm">{children}</p>}
      </div>
      {action}
    </header>
  );
}

export function State({ query, empty, children }) {
  if (query.isPending)
    return (
      <p role="status" className="muted py-6">
        Loading…
      </p>
    );
  if (query.isError)
    return (
      <div className="py-5">
        <p role="alert" className="text-sm text-rose-300">
          Could not load data. {query.error.message}
        </p>
        <button className="btn mt-3" onClick={() => query.refetch()}>
          Retry
        </button>
      </div>
    );
  return empty ? <p className="muted py-6">{empty}</p> : children;
}

function Feedback({ action }) {
  return (
    <>
      {action.error && (
        <p role="alert" className="text-sm text-rose-300">
          {action.error}
        </p>
      )}
      {action.message && (
        <p role="status" className="text-sm text-cyan-200">
          {action.message}
        </p>
      )}
    </>
  );
}

function useAction() {
  const { api } = useSession();
  const client = useQueryClient();
  const busy = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  async function run(path, options, notice, keys, after) {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    setError('');
    setMessage('');
    try {
      const result = await api(path, options);
      after?.(result);
      setMessage(
        result?.schedulerSync === 'pending'
          ? notice +
              ' Saved to the database. Scheduler synchronization is pending.'
          : notice,
      );
      await Promise.all(
        keys.map((key) => client.invalidateQueries({ queryKey: [key] })),
      );
      return true;
    } catch (failure) {
      setError(failure.message || 'The request could not be completed.');
      return false;
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  return { run, pending, error, message };
}

export function useData(key, path, enabled = true, refetchInterval) {
  const { api } = useSession();
  return useQuery({
    queryKey: key,
    queryFn: ({ signal }) => api(path, { signal }),
    enabled,
    refetchInterval,
  });
}

function useOffset() {
  const [offset, setOffset] = useState(0);
  return { offset, setOffset };
}

function Paginate({ offset, next, onChange }) {
  if (!offset && next == null) return null;
  return (
    <nav
      aria-label="Pagination"
      className="mt-4 flex items-center justify-end gap-3"
    >
      <button
        className="btn"
        disabled={!offset}
        onClick={() => onChange(Math.max(0, offset - pageSize))}
      >
        <ChevronLeft size={16} /> Previous
      </button>
      <span className="muted text-sm">
        Page {Math.floor(offset / pageSize) + 1}
      </span>
      <button
        className="btn"
        disabled={next == null}
        onClick={() => onChange(next)}
      >
        Next <ChevronRight size={16} />
      </button>
    </nav>
  );
}

function Table({ labels, children }) {
  return (
    <div className="overflow-x-auto">
      <table className="table w-full min-w-max text-left text-sm">
        <thead>
          <tr>
            {labels.map((label) => (
              <th key={label} scope="col">
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

function Health({ monitor }) {
  const status = monitor.enabled ? monitor.status : 'paused';
  const tone = ['up', 'down', 'paused'].includes(status) ? status : '';
  return <span className={'badge capitalize ' + tone}>{status}</span>;
}

function Input({ label, name, value, ...rest }) {
  return (
    <label className="field">
      <span>{label}</span>
      <input
        className="w-full"
        name={name}
        defaultValue={value}
        required
        {...rest}
      />
    </label>
  );
}

function MonitorForm({ monitor, heartbeat = false, action, onSave, close }) {
  function submit(event) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    const body = {
      name: values.get('name').trim(),
      intervalSeconds: Number(values.get('intervalSeconds')),
    };
    if (heartbeat) body.graceSeconds = Number(values.get('graceSeconds'));
    else {
      body.url = values.get('url').trim();
      body.timeoutMs = Number(values.get('timeoutMs'));
      body.expectedStatus = Number(values.get('expectedStatus'));
    }
    onSave(body);
  }

  return (
    <form
      aria-label={monitor ? 'Edit monitor' : 'Create monitor'}
      className="grid gap-4"
      onSubmit={submit}
    >
      <h2 className="text-lg font-semibold">
        {monitor
          ? 'Edit settings'
          : heartbeat
            ? 'New heartbeat monitor'
            : 'New HTTP monitor'}
      </h2>
      <div className="grid gap-3 sm:grid-cols-2">
        <Input
          label="Name"
          name="name"
          value={monitor?.name}
          maxLength={100}
          placeholder={heartbeat ? 'Nightly backup' : 'Production API'}
        />
        {!heartbeat && (
          <Input
            label="Target URL"
            name="url"
            value={monitor?.url}
            type="url"
            maxLength={2048}
            placeholder="https://example.org/health"
          />
        )}
        <Input
          label={
            heartbeat
              ? 'Expected interval (seconds)'
              : 'Check interval (seconds)'
          }
          name="intervalSeconds"
          value={monitor?.intervalSeconds ?? (heartbeat ? 300 : 60)}
          type="number"
          min={1}
          max={86400}
        />
        {heartbeat ? (
          <Input
            label="Grace period (seconds)"
            name="graceSeconds"
            value={monitor?.graceSeconds ?? 60}
            type="number"
            min={0}
            max={86400}
          />
        ) : (
          <>
            <Input
              label="Timeout (ms)"
              name="timeoutMs"
              value={monitor?.timeoutMs ?? 3000}
              type="number"
              min={1}
              max={120000}
            />
            <Input
              label="Expected HTTP status"
              name="expectedStatus"
              value={monitor?.expectedStatus ?? 200}
              type="number"
              min={200}
              max={599}
            />
          </>
        )}
      </div>
      <p className="muted text-xs">
        {heartbeat
          ? 'The watchdog evaluates missed pings against the expected interval plus grace.'
          : 'Use a public HTTP or HTTPS URL. The timeout must be shorter than the interval.'}
      </p>
      <div className="flex flex-wrap gap-2">
        <button
          className="btn btn-primary"
          type="submit"
          disabled={action.pending}
        >
          {action.pending
            ? 'Saving…'
            : monitor
              ? 'Save settings'
              : 'Create monitor'}
        </button>
        <button
          className="btn"
          type="button"
          disabled={action.pending}
          onClick={close}
        >
          Cancel
        </button>
      </div>
    </form>
  );
}

function Secret({ value, clear }) {
  const [message, setMessage] = useState('');
  if (!value) return null;
  return (
    <section aria-label={value.title} className="panel grid gap-3">
      <h2 className="font-semibold">{value.title}</h2>
      <p className="muted text-sm">
        Copy this credential now. It is only shown when issued.
      </p>
      {value.endpoint && (
        <p className="text-sm break-all">
          POST <code>{value.endpoint}</code> with this token in the Bearer
          authorization header.
        </p>
      )}
      <code className="block rounded-lg border border-cyan-900 bg-slate-950 p-3 text-sm break-all text-cyan-100">
        {value.token}
      </code>
      <div className="flex flex-wrap gap-2">
        <button
          className="btn"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(value.token);
              setMessage('Copied to clipboard.');
            } catch {
              setMessage(
                'Clipboard access was unavailable. Select and copy the token manually.',
              );
            }
          }}
        >
          Copy credential
        </button>
        <button className="btn" onClick={clear}>
          Dismiss credential
        </button>
      </div>
      {message && (
        <p role="status" className="muted text-sm">
          {message}
        </p>
      )}
    </section>
  );
}

function MonitorCollection({ heartbeat = false }) {
  const { state } = useLocation();
  const { offset, setOffset } = useOffset();
  const list = useData(
    ['monitors', 'operations', offset],
    '/monitors?limit=' + pageSize + '&offset=' + offset,
    true,
    liveInterval,
  );
  const [creating, setCreating] = useState(false);
  const [secret, setSecret] = useState(null);
  const [search, setSearch] = useState('');
  const [healthFilter, setHealthFilter] = useState('');
  const action = useAction();
  const rows =
    list.data?.monitors.filter(
      (monitor) => !heartbeat || monitor.kind === 'heartbeat',
    ) ?? [];
  const searchTerm = search.trim().toLowerCase();
  const visibleRows = rows.filter(
    (monitor) =>
      (!healthFilter ||
        (monitor.enabled ? monitor.status : 'paused') === healthFilter) &&
      (!searchTerm ||
        [monitor.name, monitor.url].some((value) =>
          value?.toLowerCase().includes(searchTerm),
        )),
  );
  const prefix = heartbeat ? 'Heartbeat' : 'Monitor';

  function create(body) {
    setSecret(null);
    action.run(
      heartbeat ? '/monitors/heartbeat' : '/monitors',
      { method: 'POST', body },
      prefix + ' created.',
      ['monitors'],
      (result) => {
        setCreating(false);
        setOffset(0);
        if (heartbeat)
          setSecret({
            title: 'New heartbeat token',
            token: result.heartbeatToken,
            endpoint: '/api/v1/heartbeats/' + result.monitor.id,
          });
      },
    );
  }

  return (
    <div className="page grid gap-5">
      <Header
        title={heartbeat ? 'Heartbeats' : 'Monitors'}
        action={
          !creating && (
            <button
              className="btn btn-primary"
              onClick={() => setCreating(true)}
            >
              {heartbeat ? 'Add heartbeat' : 'Add HTTP monitor'}
            </button>
          )
        }
      >
        {heartbeat
          ? 'Track scheduled jobs and background processes through inbound pings.'
          : 'Manage endpoint checks and open each monitor to inspect its history.'}
      </Header>
      {state?.notice && !action.message && (
        <p role="status" className="notice">
          {state.notice}
        </p>
      )}
      <Feedback action={action} />
      {secret && <Secret value={secret} clear={() => setSecret(null)} />}
      {creating && (
        <section className="panel">
          <MonitorForm
            heartbeat={heartbeat}
            action={action}
            onSave={create}
            close={() => setCreating(false)}
          />
        </section>
      )}
      <section className="panel">
        {rows.length > 0 && (
          <div className="collection-filters">
            <label className="field">
              Search this page
              <input
                type="search"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Name or endpoint"
              />
            </label>
            <label className="field">
              Status
              <select
                value={healthFilter}
                onChange={(event) => setHealthFilter(event.target.value)}
              >
                <option value="">All statuses</option>
                <option value="up">Up</option>
                <option value="failing">Failing</option>
                <option value="down">Down</option>
                <option value="paused">Paused</option>
                <option value="unknown">Unknown</option>
              </select>
            </label>
          </div>
        )}
        <State
          query={list}
          empty={
            !rows.length &&
            (list.data?.monitors.length
              ? 'No heartbeat monitors on this page. Continue browsing for additional monitors.'
              : 'No monitors on this page.')
          }
        >
          <Table
            labels={
              heartbeat
                ? ['Name', 'Status', 'Interval', 'Last heartbeat', 'Actions']
                : ['Name', 'Kind', 'Status', 'Interval', 'Actions']
            }
          >
            {visibleRows.map((monitor) => (
              <tr key={monitor.id}>
                <td>
                  <Link
                    className="font-semibold text-cyan-200 hover:underline"
                    to={'/monitors/' + monitor.id}
                  >
                    {monitor.name}
                  </Link>
                  {!heartbeat && (
                    <p
                      className="muted max-w-64 truncate text-xs"
                      title={monitor.url ?? undefined}
                    >
                      {monitor.url || 'Inbound signal'}
                    </p>
                  )}
                </td>
                {!heartbeat && (
                  <td>{monitor.kind === 'heartbeat' ? 'Heartbeat' : 'HTTP'}</td>
                )}
                <td>
                  <Health monitor={monitor} />
                </td>
                <td>{monitor.intervalSeconds}s</td>
                {heartbeat && <td>{when(monitor.lastHeartbeatAt)}</td>}
                <td>
                  <Link
                    className="btn"
                    to={'/monitors/' + monitor.id}
                    aria-label={'Manage ' + monitor.name}
                  >
                    Manage
                  </Link>
                </td>
              </tr>
            ))}
          </Table>
          {!visibleRows.length && (
            <p className="muted pt-4" role="status">
              No matches on this page.
            </p>
          )}
        </State>
        <Paginate
          offset={offset}
          next={list.data?.nextOffset}
          onChange={setOffset}
        />
      </section>
    </div>
  );
}

export function MonitorsPage() {
  return <MonitorCollection />;
}
export function HeartbeatsPage() {
  return <MonitorCollection heartbeat />;
}

function Info({ title, icon: Icon, children }) {
  return (
    <section className="panel">
      <h2 className="mb-3 flex items-center gap-2 font-semibold">
        <Icon aria-hidden="true" size={17} className="text-cyan-300" />
        {title}
      </h2>
      {children}
    </section>
  );
}

function Certificate({ monitor }) {
  const expires = monitor.certificateExpiresAt;
  const seconds = monitor.certificateRemainingSeconds;
  return (
    <Info title="TLS certificate" icon={Shield}>
      {monitor.certificateError && (
        <p className="mb-2 text-sm text-rose-300">
          Verification failed: {words(monitor.certificateError)}
        </p>
      )}
      {expires ? (
        <dl className="grid gap-2 text-sm">
          <div>
            <dt className="muted">Verified hostname</dt>
            <dd>{monitor.certificateHost ?? 'Unavailable'}</dd>
          </div>
          <div>
            <dt className="muted">Last observed expiry</dt>
            <dd>{when(expires)}</dd>
          </div>
          <div>
            <dt className="muted">Time remaining</dt>
            <dd>
              {seconds == null
                ? 'Unavailable'
                : seconds <= 0
                  ? 'Expired'
                  : metric(seconds / 86400, ' days')}
            </dd>
          </div>
        </dl>
      ) : (
        <p className="muted text-sm">
          {monitor.url?.startsWith('https:')
            ? 'No verified certificate has been observed yet.'
            : 'This endpoint does not use HTTPS.'}
        </p>
      )}
    </Info>
  );
}

function Checks({ id }) {
  const { offset, setOffset } = useOffset();
  const query = useData(
    ['checks', id, offset],
    '/monitors/' + id + '/checks?limit=' + pageSize + '&offset=' + offset,
  );

  return (
    <Info title="Check history" icon={Activity}>
      <State
        query={query}
        empty={
          query.data?.checks.length === 0 && 'No checks have been recorded.'
        }
      >
        <Table
          labels={['Scheduled', 'Result', 'HTTP status', 'Latency', 'Failure']}
        >
          {query.data?.checks.map((check) => (
            <tr key={check.checkId}>
              <td>{when(check.scheduledAt)}</td>
              <td>
                <span
                  className={
                    check.success ? 'text-emerald-300' : 'text-rose-300'
                  }
                >
                  {check.success ? 'Passed' : 'Failed'}
                </span>
              </td>
              <td>{check.statusCode ?? '—'}</td>
              <td>{metric(check.durationMs, ' ms')}</td>
              <td>{check.failure ? words(check.failure) : '—'}</td>
            </tr>
          ))}
        </Table>
      </State>
      <Paginate
        offset={offset}
        next={query.data?.nextOffset}
        onChange={setOffset}
      />
    </Info>
  );
}

export function MonitorPage() {
  const { id } = useParams();
  const query = useData(
    ['monitor', id],
    '/monitors/' + encodeURIComponent(id),
    true,
    liveInterval,
  );
  return (
    <State query={query}>
      <MonitorDetails key={id} id={id} monitor={query.data?.monitor} />
    </State>
  );
}

function MonitorDetails({ id, monitor }) {
  const action = useAction();
  const navigate = useNavigate();
  const [editing, setEditing] = useState(false);
  const [secret, setSecret] = useState(null);
  const path = '/monitors/' + encodeURIComponent(id);
  const keys = ['monitor', 'monitors'];
  const heartbeat = monitor.kind === 'heartbeat';
  const back = heartbeat ? '/heartbeats' : '/monitors';

  return (
    <div className="page grid gap-5">
      <Link
        className="muted inline-flex w-fit items-center gap-2 text-sm hover:text-cyan-200"
        to={back}
      >
        <ArrowLeft size={15} /> {heartbeat ? 'Heartbeats' : 'Monitors'}
      </Link>
      <Header
        title={monitor.name}
        eyebrow={heartbeat ? 'Heartbeat monitor' : 'HTTP monitor'}
        action={<Health monitor={monitor} />}
      >
        {heartbeat
          ? 'Inbound job monitoring and watchdog history.'
          : monitor.url}
      </Header>
      <Feedback action={action} />
      {secret && <Secret value={secret} clear={() => setSecret(null)} />}
      <div className="flex flex-wrap gap-2">
        <button
          className="btn"
          disabled={action.pending}
          onClick={() => setEditing(!editing)}
        >
          Edit settings
        </button>
        <button
          className="btn"
          disabled={action.pending}
          onClick={() =>
            action.run(
              path + (monitor.enabled ? '/pause' : '/resume'),
              { method: 'POST' },
              monitor.enabled ? 'Monitor paused.' : 'Monitor resumed.',
              keys,
            )
          }
        >
          {monitor.enabled ? 'Pause monitor' : 'Resume monitor'}
        </button>
        {heartbeat && (
          <button
            className="btn"
            disabled={action.pending}
            onClick={() => {
              if (
                !window.confirm(
                  'Replace the existing heartbeat token? Update all senders after rotation.',
                )
              )
                return;
              setSecret(null);
              action.run(
                path + '/heartbeat/rotate',
                { method: 'POST' },
                'Heartbeat token rotated.',
                [],
                (result) =>
                  setSecret({
                    title: 'Replacement heartbeat token',
                    token: result.heartbeatToken,
                    endpoint: '/api/v1/heartbeats/' + id,
                  }),
              );
            }}
          >
            Rotate token
          </button>
        )}
        <button
          className="btn text-rose-200"
          disabled={action.pending}
          onClick={() => {
            if (
              window.confirm('Delete this monitor and its incident history?')
            ) {
              action.run(
                path,
                { method: 'DELETE' },
                'Monitor deleted.',
                keys,
                (result) => {
                  const notice =
                    result.schedulerSync === 'pending'
                      ? 'Monitor deleted. Scheduler synchronization is pending.'
                      : 'Monitor deleted.';
                  navigate(back, { replace: true, state: { notice } });
                },
              );
            }
          }}
        >
          Delete monitor
        </button>
        <Link
          className="btn"
          to={'/incidents?monitor=' + encodeURIComponent(id)}
        >
          Incidents
        </Link>
        <Link
          className="btn"
          to={'/analytics?monitor=' + encodeURIComponent(id)}
        >
          Analytics
        </Link>
      </div>
      {editing && (
        <section className="panel">
          <MonitorForm
            monitor={monitor}
            heartbeat={heartbeat}
            action={action}
            close={() => setEditing(false)}
            onSave={(body) => {
              if (!heartbeat && body.url === monitor.url) delete body.url;
              action.run(
                path + (heartbeat ? '/heartbeat' : ''),
                { method: 'PATCH', body },
                'Monitor updated.',
                keys,
                () => setEditing(false),
              );
            }}
          />
        </section>
      )}
      <div className="grid gap-4 md:grid-cols-2">
        <Info title="Configuration" icon={heartbeat ? HeartPulse : Globe2}>
          <dl className="grid gap-2 text-sm">
            <div>
              <dt className="muted">Interval</dt>
              <dd>{metric(monitor.intervalSeconds, ' seconds')}</dd>
            </div>
            {heartbeat ? (
              <div>
                <dt className="muted">Grace period</dt>
                <dd>{metric(monitor.graceSeconds, ' seconds')}</dd>
              </div>
            ) : (
              <>
                <div>
                  <dt className="muted">Timeout</dt>
                  <dd>{metric(monitor.timeoutMs, ' ms')}</dd>
                </div>
                <div>
                  <dt className="muted">Expected status</dt>
                  <dd>{monitor.expectedStatus}</dd>
                </div>
              </>
            )}
          </dl>
        </Info>
        {heartbeat ? (
          <Info title="Inbound signal" icon={Clock3}>
            <p className="muted text-sm">Last accepted heartbeat</p>
            <p className="mt-1 text-sm">
              {monitor.lastHeartbeatAt
                ? when(monitor.lastHeartbeatAt)
                : 'No heartbeat received yet'}
            </p>
            <p className="muted mt-3 text-sm break-all">
              <code>POST /api/v1/heartbeats/{id}</code>
            </p>
          </Info>
        ) : (
          <Certificate monitor={monitor} />
        )}
      </div>
      <Checks key={id} id={id} />
    </div>
  );
}

function MonitorPicker({ children }) {
  const [params, setParams] = useSearchParams();
  const selected = params.get('monitor');
  const [offset, setOffset] = useState(0);
  const list = useData(
    ['monitors', 'picker', offset],
    '/monitors?limit=' + pageSize + '&offset=' + offset,
  );
  const rows = list.data?.monitors ?? [];
  const id = selected ?? rows[0]?.id;
  const detail = useData(
    ['monitor', id],
    '/monitors/' + encodeURIComponent(id ?? ''),
    Boolean(id) && !rows.some((monitor) => monitor.id === id),
  );
  const offPage = id && !rows.some((monitor) => monitor.id === id);

  return (
    <>
      <section className="panel">
        <State
          query={list}
          empty={!rows.length && !id && 'Create a monitor to view its history.'}
        >
          <label className="field max-w-md">
            <span>Monitor</span>
            <select
              value={id ?? ''}
              onChange={(event) => setParams({ monitor: event.target.value })}
            >
              {offPage && (
                <option value={id}>
                  {detail.data?.monitor.name ?? 'Selected monitor'}
                </option>
              )}
              {rows.map((monitor) => (
                <option value={monitor.id} key={monitor.id}>
                  {monitor.name}
                </option>
              ))}
            </select>
          </label>
          <Paginate
            offset={offset}
            next={list.data?.nextOffset}
            onChange={(next) => {
              if (id && !selected)
                setParams({ monitor: id }, { replace: true });
              setOffset(next);
            }}
          />
        </State>
      </section>
      {id && children(id)}
    </>
  );
}

function IncidentTimeline({ id }) {
  const { offset, setOffset } = useOffset();
  const query = useData(
    ['incidents', id, offset],
    '/monitors/' +
      encodeURIComponent(id) +
      '/incidents?limit=' +
      pageSize +
      '&offset=' +
      offset,
  );
  return (
    <Info title="Incident timeline" icon={TriangleAlert}>
      <State
        query={query}
        empty={
          !query.data?.incidents.length &&
          'No incidents recorded for this monitor.'
        }
      >
        <ol className="grid gap-3">
          {query.data?.incidents.map((item) => (
            <li
              key={item.id}
              className="rounded-xl border border-slate-800 bg-slate-950/40 p-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="font-semibold capitalize">
                  {words(item.failure)}
                </h3>
                <span
                  className={'badge ' + (item.resolvedAt ? 'success' : 'error')}
                >
                  {item.resolvedAt ? 'Resolved' : 'Ongoing'}
                </span>
              </div>
              <p className="muted mt-2 text-sm">
                Opened {when(item.openedAt)}
                {item.resolvedAt && ' · Resolved ' + when(item.resolvedAt)}
              </p>
            </li>
          ))}
        </ol>
      </State>
      <Paginate
        offset={offset}
        next={query.data?.nextOffset}
        onChange={setOffset}
      />
    </Info>
  );
}

export function IncidentsPage() {
  return (
    <div className="page grid gap-5">
      <Header title="Incidents">
        Inspect the timeline of outages and recoveries for each monitor.
      </Header>
      <MonitorPicker>
        {(id) => <IncidentTimeline key={id} id={id} />}
      </MonitorPicker>
    </div>
  );
}

function ChannelForm({ item, action, close, save }) {
  const [kind, setKind] = useState(item?.kind ?? 'email');
  function submit(event) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const body = {
      destination: fields.get('destination').trim(),
      enabled: fields.has('enabled'),
    };
    if (!item) body.kind = kind;
    save(body);
  }

  return (
    <form
      aria-label={item ? 'Edit alert channel' : 'Create alert channel'}
      onSubmit={submit}
      className="grid gap-4"
    >
      <h2 className="text-lg font-semibold">
        {item ? 'Edit destination' : 'New alert channel'}
      </h2>
      <div className="grid gap-3 sm:grid-cols-2">
        {!item && (
          <label className="field">
            <span>Channel type</span>
            <select
              value={kind}
              onChange={(event) => setKind(event.target.value)}
            >
              <option value="email">Email</option>
              <option value="webhook">Webhook</option>
            </select>
          </label>
        )}
        <Input
          key={kind}
          label={kind === 'email' ? 'Email address' : 'Webhook URL'}
          name="destination"
          value={item?.destination}
          type={kind === 'email' ? 'email' : 'url'}
          maxLength={kind === 'email' ? 254 : 2048}
        />
      </div>
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          name="enabled"
          defaultChecked={item?.enabled ?? true}
        />{' '}
        Enable delivery
      </label>
      {kind === 'webhook' && (
        <p className="muted text-sm">
          Use a public URL without credentials or query parameters. Delivery
          does not follow redirects.
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <button
          className="btn btn-primary"
          type="submit"
          disabled={action.pending}
        >
          {action.pending
            ? 'Saving…'
            : item
              ? 'Save channel'
              : 'Create channel'}
        </button>
        <button
          className="btn"
          type="button"
          disabled={action.pending}
          onClick={close}
        >
          Cancel
        </button>
      </div>
    </form>
  );
}

export function AlertsPage() {
  const { offset, setOffset } = useOffset();
  const list = useData(
    ['alerts', offset],
    '/alert-channels?limit=' + pageSize + '&offset=' + offset,
  );
  const action = useAction();
  const [editing, setEditing] = useState(null);
  const [secret, setSecret] = useState(null);
  const keys = ['alerts'];
  const channels = list.data?.channels ?? [];
  const item = channels.find((channel) => channel.id === editing);
  const form = editing === 'new' || item;

  function issued(result) {
    if (result?.channel?.signingSecret)
      setSecret({
        title: 'Webhook signing secret',
        token: result.channel.signingSecret,
      });
  }

  function save(body) {
    setSecret(null);
    action.run(
      item ? '/alert-channels/' + item.id : '/alert-channels',
      { method: item ? 'PATCH' : 'POST', body },
      item ? 'Alert channel updated.' : 'Alert channel created.',
      keys,
      (result) => {
        if (!item) setOffset(0);
        setEditing(null);
        issued(result);
      },
    );
  }

  return (
    <div className="page grid gap-5">
      <Header
        title="Alert channels"
        action={
          <button
            className="btn btn-primary"
            onClick={() => setEditing('new')}
            disabled={action.pending}
          >
            Add channel
          </button>
        }
      >
        Deliver incident and recovery notifications to email or a signed
        webhook.
      </Header>
      <Feedback action={action} />
      {secret && <Secret value={secret} clear={() => setSecret(null)} />}
      {form && (
        <section className="panel">
          <ChannelForm
            key={editing}
            item={item}
            action={action}
            save={save}
            close={() => setEditing(null)}
          />
        </section>
      )}
      <Info title="Delivery destinations" icon={Bell}>
        <State
          query={list}
          empty={
            !channels.length &&
            'No channels on this page. If none are configured, notifications go to your account email.'
          }
        >
          <Table labels={['Destination', 'Type', 'Delivery', 'Actions']}>
            {channels.map((channel) => {
              const route = '/alert-channels/' + channel.id;
              return (
                <tr key={channel.id}>
                  <td>
                    <span
                      className="block max-w-64 truncate"
                      title={channel.destination}
                    >
                      {channel.destination}
                    </span>
                  </td>
                  <td className="capitalize">{channel.kind}</td>
                  <td>
                    <span
                      className={'badge ' + (channel.enabled ? 'success' : '')}
                    >
                      {channel.enabled ? 'Enabled' : 'Disabled'}
                    </span>
                  </td>
                  <td>
                    <div className="flex gap-2">
                      <button
                        className="btn"
                        disabled={action.pending}
                        onClick={() => setEditing(channel.id)}
                        aria-label={'Edit ' + channel.destination}
                      >
                        Edit
                      </button>
                      <button
                        className="btn"
                        disabled={action.pending}
                        onClick={() => {
                          setSecret(null);
                          action.run(
                            route,
                            {
                              method: 'PATCH',
                              body: { enabled: !channel.enabled },
                            },
                            channel.enabled
                              ? 'Delivery disabled.'
                              : 'Delivery enabled.',
                            keys,
                            issued,
                          );
                        }}
                        aria-label={
                          (channel.enabled ? 'Disable ' : 'Enable ') +
                          channel.destination
                        }
                      >
                        {channel.enabled ? 'Disable' : 'Enable'}
                      </button>
                      {channel.kind === 'webhook' && (
                        <button
                          className="btn"
                          disabled={action.pending}
                          onClick={() => {
                            if (
                              !window.confirm(
                                'Replace this webhook signing secret? Update the receiver after rotation.',
                              )
                            )
                              return;
                            setSecret(null);
                            action.run(
                              route,
                              { method: 'PATCH', body: { rotateSecret: true } },
                              'Signing secret rotated.',
                              keys,
                              issued,
                            );
                          }}
                        >
                          Rotate secret
                        </button>
                      )}
                      <button
                        className="btn text-rose-200"
                        disabled={action.pending}
                        onClick={() => {
                          if (window.confirm('Delete this alert channel?')) {
                            action.run(
                              route,
                              { method: 'DELETE' },
                              'Alert channel deleted.',
                              keys,
                              () => {
                                setOffset(0);
                                setEditing(null);
                              },
                            );
                          }
                        }}
                        aria-label={'Delete ' + channel.destination}
                      >
                        Delete
                      </button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </Table>
        </State>
        <Paginate
          offset={offset}
          next={list.data?.nextOffset}
          onChange={(next) => {
            setOffset(next);
            setEditing(null);
          }}
        />
      </Info>
    </div>
  );
}

function presets(hours) {
  const end = Math.floor(Date.now() / hour) * hour;
  return {
    start: new Date(end - hours * hour).toISOString(),
    end: new Date(end).toISOString(),
  };
}

export function completeHours(hours, start, end) {
  const byTime = new Map(hours.map((entry) => [+new Date(entry.hour), entry]));
  const data = [];
  for (let time = +new Date(start); time < +new Date(end); time += hour) {
    data.push(
      byTime.get(time) ?? {
        hour: new Date(time).toISOString(),
        successPercentage: null,
        averageResponseMs: null,
      },
    );
  }
  return data;
}

export function Chart({
  hours,
  label,
  keyName,
  unit,
  ceiling,
  exactValues = true,
}) {
  if (!hours.some((item) => item[keyName] != null)) {
    return (
      <p className="muted py-8 text-sm">
        No {label.toLowerCase()} data is available for this period.
      </p>
    );
  }
  return (
    <div
      role="img"
      aria-label={
        label +
        ' by UTC hour.' +
        (exactValues ? ' An exact-value table follows.' : '')
      }
      className="h-52 min-w-0"
    >
      <ResponsiveContainer width="100%" height="100%">
        <LineChart
          data={hours}
          margin={{ top: 8, right: 12, bottom: 4, left: 0 }}
        >
          <CartesianGrid
            vertical={false}
            stroke="#263449"
            strokeDasharray="4 4"
          />
          <XAxis
            dataKey="hour"
            tickFormatter={(value) => value.slice(5, 13).replace('T', ' ')}
            minTickGap={37}
            tick={{ fill: '#899bb5', fontSize: 10 }}
          />
          <YAxis
            domain={[0, ceiling ?? 'auto']}
            width={46}
            unit={unit}
            tick={{ fill: '#8aa0bd', fontSize: 10 }}
          />
          <Tooltip
            labelFormatter={utcHour}
            formatter={(value) => [metric(value, unit), label]}
            contentStyle={{ background: '#111c2c', borderColor: '#31415a' }}
          />
          <Line
            dataKey={keyName}
            type="linear"
            stroke="#5cdaff"
            strokeWidth={2}
            dot={{ r: 2 }}
            connectNulls={false}
            isAnimationActive={false}
          />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}

function AnalyticsReport({ id }) {
  const [range, setRange] = useState(() => presets(24));
  const query = useData(
    ['analytics', id, range.start, range.end],
    '/monitors/' +
      encodeURIComponent(id) +
      '/analytics?' +
      new URLSearchParams(range),
  );
  const summary = query.data?.summary;
  const hours = query.data?.hours ?? [];
  const plotted = summary
    ? completeHours(hours, query.data.start, query.data.end)
    : [];
  const coverage = (+new Date(range.end) - +new Date(range.start)) / hour;

  return (
    <>
      <section className="panel">
        <p className="muted text-sm">
          Completed UTC hours only. Current-hour results may still be
          processing.
        </p>
        <div
          className="mt-3 flex flex-wrap gap-2"
          role="group"
          aria-label="Analytics time window"
        >
          {[
            [24, '24 hours'],
            [168, '7 days'],
            [720, '30 days'],
          ].map(([value, label]) => (
            <button
              className={'btn ' + (coverage === value ? 'btn-primary' : '')}
              key={value}
              aria-pressed={coverage === value}
              onClick={() => setRange(presets(value))}
            >
              {label}
            </button>
          ))}
        </div>
        <p className="mt-3 text-xs text-slate-300">
          {utcHour(range.start)} to {utcHour(range.end)}
        </p>
      </section>
      <State query={query}>
        {summary && (
          <>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {[
                [
                  'Successful checks',
                  metric(summary.successPercentage, '%'),
                  summary.completed
                    ? metric(summary.successful) +
                      ' of ' +
                      metric(summary.completed) +
                      ' checks'
                    : 'No recorded checks',
                ],
                [
                  'Average response',
                  metric(summary.averageResponseMs, ' ms'),
                  'Weighted HTTP latency',
                ],
                [
                  'Incident availability',
                  metric(summary.incidentBasedAvailabilityPercentage, '%'),
                  'Requires observations in every hour',
                ],
                [
                  'Observed hours',
                  metric(summary.observedHours) + ' / ' + coverage,
                  metric(summary.incidentCount) +
                    ' incidents · ' +
                    metric(summary.recordedDowntimeSeconds, 's') +
                    ' recorded downtime',
                ],
              ].map(([label, value, detail]) => (
                <section className="panel" key={label}>
                  <h2 className="muted text-sm">{label}</h2>
                  <p className="my-2 text-xl font-semibold">{value}</p>
                  <p className="muted text-xs">{detail}</p>
                </section>
              ))}
            </div>
            <div className="grid min-w-0 gap-4 xl:grid-cols-2">
              <Info title="Successful checks" icon={ChartNoAxesCombined}>
                <Chart
                  hours={plotted}
                  label="Successful checks"
                  keyName="successPercentage"
                  unit="%"
                  ceiling={100}
                />
              </Info>
              <Info title="Average latency" icon={Activity}>
                <Chart
                  hours={plotted}
                  label="Response time"
                  keyName="averageResponseMs"
                  unit=" ms"
                />
              </Info>
            </div>
            <Info title="Hourly data" icon={Clock3}>
              {hours.length ? (
                <Table
                  labels={[
                    'Hour (UTC)',
                    'Completed',
                    'Successful',
                    'Failed',
                    'Success rate',
                    'Average',
                    'Minimum',
                    'Maximum',
                  ]}
                >
                  {hours.map((item) => (
                    <tr key={item.hour}>
                      <td>{utcHour(item.hour)}</td>
                      <td>{item.completed}</td>
                      <td>{item.successful}</td>
                      <td>{item.failed}</td>
                      <td>{metric(item.successPercentage, '%')}</td>
                      <td>{metric(item.averageResponseMs, ' ms')}</td>
                      <td>{metric(item.minimumResponseMs, ' ms')}</td>
                      <td>{metric(item.maximumResponseMs, ' ms')}</td>
                    </tr>
                  ))}
                </Table>
              ) : (
                <p className="muted text-sm">
                  No completed rollups exist in this window. Missing hours are
                  left blank.
                </p>
              )}
            </Info>
          </>
        )}
      </State>
    </>
  );
}

export function AnalyticsPage() {
  return (
    <div className="page grid gap-5">
      <Header title="Analytics">
        Review historical check success, latency and recorded downtime.
      </Header>
      <MonitorPicker>
        {(id) => <AnalyticsReport key={id} id={id} />}
      </MonitorPicker>
    </div>
  );
}
