import { useCallback, useEffect, useState, type ReactNode } from 'react';
import AppShell from '@luxel-examples/app-template/components/AppShell';
import SessionBar from '@luxel-examples/app-template/components/SessionBar';
import { PATHS, type RouteId } from '@luxel-examples/app-template/routes';
import type { Account, DashboardData, SessionInfo, Transaction } from '@luxel-examples/app-template/types';
import DashboardView from '@luxel-examples/app-template/views/DashboardView';
import LedgerDashboardPage from '@luxel-examples/app-template/views/LedgerDashboardView';
import LedgerTransactionsPage from '@luxel-examples/app-template/views/LedgerTransactionsView';
import { DEFAULT_FILTERS } from '@luxel-examples/app-template/ledgerClient';
import LoginView from '@luxel-examples/app-template/views/LoginView';
import SecureTransferView from '@luxel-examples/app-template/views/SecureTransferView';
import TransactionsView from '@luxel-examples/app-template/views/TransactionsView';
import TransferView from '@luxel-examples/app-template/views/TransferView';
import { fetchSession, getJson, login, logout, UnauthorizedError } from './api';

const VARIANT = '01-react-spa';

/** Scenario A ("Transferencia Segura"): a standalone page outside the app shell. */
const SECURE_TRANSFER_PATH = '/secure-transfer';
/** Scenarios B and C (shared/ledger/SPEC.md): standalone pages too, fed by the ledger JSON API. */
const LEDGER_DASHBOARD_PATH = '/dashboard';
const LEDGER_TRANSACTIONS_PATH = '/transactions';
const STANDALONE_PATHS = new Set([SECURE_TRANSFER_PATH, LEDGER_DASHBOARD_PATH, LEDGER_TRANSACTIONS_PATH]);

const ROUTE_BY_PATH: Record<string, RouteId> = {
  [PATHS.dashboard]: 'dashboard',
  [PATHS.transactions]: 'transactions',
  [PATHS.transfer]: 'transfer',
};

type SessionState = { status: 'loading' } | { status: 'ready'; info: SessionInfo };

type Resource<T> = { status: 'loading' } | { status: 'ready'; data: T } | { status: 'error'; message: string };

/** Fetches one API resource for the current route; a 401 means the session ended. */
function useResource<T>(path: string, onUnauthorized: () => void): Resource<T> {
  const [state, setState] = useState<Resource<T>>({ status: 'loading' });
  useEffect(() => {
    let active = true;
    setState({ status: 'loading' });
    getJson<T>(path).then(
      (data) => active && setState({ status: 'ready', data }),
      (error: unknown) => {
        if (!active) return;
        if (error instanceof UnauthorizedError) onUnauthorized();
        else setState({ status: 'error', message: error instanceof Error ? error.message : 'Error inesperado.' });
      },
    );
    return () => {
      active = false;
    };
  }, [path, onUnauthorized]);
  return state;
}

function Pending<T>({ resource, children }: { resource: Resource<T>; children: (data: T) => ReactNode }) {
  if (resource.status === 'ready') return <>{children(resource.data)}</>;
  if (resource.status === 'error') {
    return (
      <p className="notice notice--error" role="alert">
        {resource.message}
      </p>
    );
  }
  return <p className="panel__meta">Cargando…</p>;
}

function DashboardRoute({ onUnauthorized }: { onUnauthorized: () => void }) {
  const resource = useResource<DashboardData>('/api/dashboard', onUnauthorized);
  return <Pending resource={resource}>{(data) => <DashboardView data={data} variant={VARIANT} />}</Pending>;
}

function TransactionsRoute({ onUnauthorized }: { onUnauthorized: () => void }) {
  const resource = useResource<readonly Transaction[]>('/api/transactions', onUnauthorized);
  return (
    <Pending resource={resource}>{(rows) => <TransactionsView transactions={rows} variant={VARIANT} />}</Pending>
  );
}

function TransferRoute({ csrfToken, onUnauthorized }: { csrfToken: string; onUnauthorized: () => void }) {
  const resource = useResource<{ accounts: readonly Account[] }>('/api/accounts', onUnauthorized);
  return (
    <Pending resource={resource}>
      {({ accounts }) => (
        <TransferView
          initialBalanceCents={accounts.find((a) => a.id === 'checking')?.balanceCents ?? 0}
          csrfToken={csrfToken}
          variant={VARIANT}
        />
      )}
    </Pending>
  );
}

function SecureTransferRoute({ csrfToken, onUnauthorized }: { csrfToken: string; onUnauthorized: () => void }) {
  const resource = useResource<{ accounts: readonly Account[] }>('/api/accounts', onUnauthorized);
  if (resource.status !== 'ready') return <Pending resource={resource}>{() => null}</Pending>;
  return (
    <SecureTransferView
      initialBalanceCents={resource.data.accounts.find((a) => a.id === 'checking')?.balanceCents ?? 0}
      csrfToken={csrfToken}
      variant={VARIANT}
    />
  );
}

/**
 * Traditional SPA: one bundle with every view and a History API router. The
 * server returns the same empty index.html for every route (after checking the
 * session cookie); the user data arrives from the JSON API once the JS runs.
 */
export default function App() {
  const [path, setPath] = useState<string>(() => window.location.pathname);
  const [session, setSession] = useState<SessionState>({ status: 'loading' });

  const navigate = useCallback((to: string, replace = false) => {
    if (replace) window.history.replaceState(null, '', to);
    else window.history.pushState(null, '', to);
    setPath(to);
    window.scrollTo(0, 0);
  }, []);

  const refreshSession = useCallback(() => {
    fetchSession().then(
      (info) => setSession({ status: 'ready', info }),
      () => setSession({ status: 'ready', info: { authenticated: false, user: null, csrfToken: '' } }),
    );
  }, []);

  useEffect(refreshSession, [refreshSession]);

  useEffect(() => {
    const onPopState = (): void => setPath(window.location.pathname);
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const onUnauthorized = useCallback(() => {
    refreshSession();
    navigate(PATHS.login, true);
  }, [refreshSession, navigate]);

  const info = session.status === 'ready' ? session.info : null;
  const route = ROUTE_BY_PATH[path];
  const redirect =
    info === null
      ? null
      : !info.authenticated
        ? path === PATHS.login
          ? null
          : PATHS.login
        : path === PATHS.login || (route === undefined && !STANDALONE_PATHS.has(path))
          ? PATHS.dashboard
          : null;

  useEffect(() => {
    if (redirect !== null) navigate(redirect, true);
  }, [redirect, navigate]);

  if (info === null || redirect !== null) return null;

  if (path === PATHS.login || !info.user) {
    return (
      <LoginView
        variant={VARIANT}
        csrfToken={info.csrfToken}
        onLogin={async (username, password) => {
          const result = await login(info.csrfToken, username, password);
          if (typeof result === 'string') return result;
          setSession({ status: 'ready', info: result });
          navigate(PATHS.dashboard);
          return null;
        }}
      />
    );
  }
  if (path === SECURE_TRANSFER_PATH) {
    return <SecureTransferRoute csrfToken={info.csrfToken} onUnauthorized={onUnauthorized} />;
  }
  if (path === LEDGER_DASHBOARD_PATH) {
    return <LedgerDashboardPage initial={null} variant={VARIANT} onUnauthorized={onUnauthorized} />;
  }
  if (path === LEDGER_TRANSACTIONS_PATH) {
    return <LedgerTransactionsPage initialFilters={DEFAULT_FILTERS} initialPage={null} variant={VARIANT} onUnauthorized={onUnauthorized} />;
  }
  if (route === undefined) return null;

  return (
    <AppShell
      active={route}
      onNavigate={navigate}
      session={
        <SessionBar
          user={info.user}
          csrfToken={info.csrfToken}
          onLogout={() => {
            void logout(info.csrfToken).then(() => {
              setSession({ status: 'loading' });
              refreshSession();
              navigate(PATHS.login);
            });
          }}
        />
      }
    >
      {route === 'dashboard' && <DashboardRoute onUnauthorized={onUnauthorized} />}
      {route === 'transactions' && <TransactionsRoute onUnauthorized={onUnauthorized} />}
      {route === 'transfer' && <TransferRoute csrfToken={info.csrfToken} onUnauthorized={onUnauthorized} />}
    </AppShell>
  );
}
