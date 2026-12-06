import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  BrowserRouter,
  Link,
  Navigate,
  NavLink,
  Outlet,
  Route,
  Routes,
  useLocation,
  useNavigate,
} from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  Activity,
  Bell,
  ChartNoAxesCombined,
  CircleAlert,
  LayoutDashboard,
  LogOut,
  Radio,
  Server,
} from 'lucide-react';
import { SessionProvider, useSession } from './auth.jsx';
import { DashboardPage } from './pages/dashboard.jsx';
import {
  MonitorsPage,
  MonitorPage,
  IncidentsPage,
  AlertsPage,
  HeartbeatsPage,
  AnalyticsPage,
} from './pages/operations.jsx';
import './styles.css';

const links = [
  ['/', 'Overview', LayoutDashboard],
  ['/monitors', 'Monitors', Server],
  ['/incidents', 'Incidents', CircleAlert],
  ['/analytics', 'Analytics', ChartNoAxesCombined],
  ['/heartbeats', 'Heartbeats', Radio],
  ['/alert-channels', 'Alert channels', Bell],
];

function Brand() {
  return (
    <span className="brand">
      <span className="brand-mark">
        <Activity size={22} aria-hidden="true" />
      </span>
      <span>Uptime Monitor</span>
    </span>
  );
}

function AuthPage({ registering = false }) {
  const { user, login, register, notice } = useSession();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [created, setCreated] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  if (user) return <Navigate to="/" replace />;

  async function submit(event) {
    event.preventDefault();
    if (busy) return;
    const form = new FormData(event.currentTarget);
    const credentials = {
      email: form.get('email'),
      password: form.get('password'),
    };
    setError(null);
    if (new TextEncoder().encode(credentials.password).length > 72) {
      setError('Use a password of at most 72 UTF-8 bytes.');
      return;
    }
    setBusy(true);
    try {
      if (registering) {
        await register(credentials);
        setCreated(true);
      } else {
        await login(credentials);
        navigate('/', { replace: true });
      }
    } catch (failure) {
      setError(failure.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="auth-screen">
      <div className="auth-stage">
        <div className="auth-brand">
          <Brand />
        </div>
        <section className="panel auth-panel" aria-labelledby="auth-title">
          <h1 id="auth-title">
            {created
              ? 'Account created'
              : registering
                ? 'Create your account'
                : 'Sign in'}
          </h1>
          <p className="muted">
            {created
              ? 'Sign in with your new credentials.'
              : registering
                ? 'Create an account to manage your monitors.'
                : 'Access your monitors, incidents, and analytics.'}
          </p>
          {created ? (
            <Link to="/login" className="btn btn-primary">
              Go to sign in
            </Link>
          ) : (
            <form className="auth-form" onSubmit={submit}>
              {notice && !error && (
                <p role="status" className="notice">
                  {notice}
                </p>
              )}
              {error && (
                <p role="alert" className="notice error">
                  {error}
                </p>
              )}
              <label className="field">
                Email address
                <input
                  required
                  type="email"
                  name="email"
                  autoComplete="username"
                  maxLength={254}
                />
              </label>
              <div className="field">
                <label htmlFor="password">Password</label>
                <div className="password-field">
                  <input
                    id="password"
                    required
                    type={showPassword ? 'text' : 'password'}
                    name="password"
                    minLength={registering ? 12 : 1}
                    maxLength={72}
                    autoComplete={
                      registering ? 'new-password' : 'current-password'
                    }
                    aria-describedby={registering ? 'password-help' : undefined}
                  />
                  <button
                    type="button"
                    className="btn"
                    aria-controls="password"
                    onClick={() => setShowPassword((visible) => !visible)}
                  >
                    {showPassword ? 'Hide' : 'Show'} password
                  </button>
                </div>
              </div>
              {registering && (
                <p id="password-help" className="muted small">
                  At least 12 characters and at most 72 UTF-8 bytes.
                </p>
              )}
              <button
                className="btn btn-primary auth-submit"
                disabled={busy}
                type="submit"
              >
                {busy
                  ? 'Please wait…'
                  : registering
                    ? 'Create account'
                    : 'Sign in'}
              </button>
              <p className="muted auth-switch">
                {registering
                  ? 'Already have an account?'
                  : 'New to Uptime Monitor?'}{' '}
                <Link to={registering ? '/login' : '/register'}>
                  {registering ? 'Sign in' : 'Create an account'}
                </Link>
              </p>
            </form>
          )}
        </section>
      </div>
    </main>
  );
}

function ApplicationLayout() {
  const { user, logout } = useSession();
  const location = useLocation();
  const title =
    links.find(([path]) => path === location.pathname)?.[1] ??
    (location.pathname.startsWith('/monitors/')
      ? 'Monitor details'
      : 'Workspace');
  useEffect(() => {
    document.title = title + ' | Uptime Monitor';
  }, [title]);
  if (!user) return <Navigate to="/login" replace />;

  return (
    <div className="app-shell">
      <a href="#main-content" className="skip-link">
        Skip to content
      </a>
      <aside className="sidebar">
        <Link
          to="/"
          className="sidebar-brand"
          aria-label="Uptime Monitor overview"
        >
          <Brand />
        </Link>
        <nav aria-label="Main navigation">
          {links.map(([target, name, Icon]) => (
            <NavLink
              key={target}
              to={target}
              end={target === '/'}
              className="nav-link"
            >
              <Icon size={17} aria-hidden="true" />
              <span>{name}</span>
            </NavLink>
          ))}
        </nav>
      </aside>
      <div className="workspace">
        <header className="topbar">
          <span className="breadcrumb">{title}</span>
          <div className="account">
            <span className="account-email" title={user.email}>
              {user.email}
            </span>
            <button
              type="button"
              className="btn signout"
              onClick={() => void logout()}
            >
              <LogOut size={16} aria-hidden="true" /> <span>Sign out</span>
            </button>
          </div>
        </header>
        <main id="main-content" tabIndex={-1} className="main-content">
          <Outlet />
        </main>
      </div>
    </div>
  );
}

function RoutesWithCache() {
  const { revision } = useSession();
  return <ScopedCache key={revision} />;
}

function ScopedCache() {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 15000,
            retry: (attempt, error) =>
              attempt === 0 && (!error?.status || error.status >= 500),
          },
          mutations: { retry: false },
        },
      }),
  );

  useEffect(() => () => client.clear(), [client]);

  return (
    <QueryClientProvider client={client}>
      <Routes>
        <Route path="/login" element={<AuthPage key="login" />} />
        <Route
          path="/register"
          element={<AuthPage key="register" registering />}
        />
        <Route element={<ApplicationLayout />}>
          <Route index element={<DashboardPage />} />
          <Route path="/monitors" element={<MonitorsPage />} />
          <Route path="/monitors/:id" element={<MonitorPage />} />
          <Route path="/incidents" element={<IncidentsPage />} />
          <Route path="/alert-channels" element={<AlertsPage />} />
          <Route path="/heartbeats" element={<HeartbeatsPage />} />
          <Route path="/analytics" element={<AnalyticsPage />} />
          <Route
            path="*"
            element={
              <section className="page">
                <h1>Page not found</h1>
                <Link to="/">Back to overview</Link>
              </section>
            }
          />
        </Route>
      </Routes>
    </QueryClientProvider>
  );
}

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <BrowserRouter>
      <SessionProvider>
        <RoutesWithCache />
      </SessionProvider>
    </BrowserRouter>
  </StrictMode>,
);
