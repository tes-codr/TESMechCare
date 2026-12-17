import { type ReactNode, createContext, useCallback, useContext, useEffect, useState } from 'react';
import { Navigate, useLocation } from 'react-router';
import { Notice } from '../components';
import { ApiError, type Me, api, describeError } from './api';

// The signed-in user for the screens, loaded from GET /auth/me. It decides only what the screens
// show; the API checks every request itself (D-068 6).

interface SessionState {
  me: Me;
  reload: () => Promise<void>;
}

const SessionContext = createContext<SessionState | undefined>(undefined);

export function useSession(): SessionState {
  const state = useContext(SessionContext);
  if (!state) throw new Error('useSession outside RequireSession');
  return state;
}

/** Shows its children only with a session; otherwise sends the person to sign in. */
export function RequireSession({ children }: { children: ReactNode }) {
  const location = useLocation();
  const [me, setMe] = useState<Me | undefined>();
  const [error, setError] = useState<unknown>();

  const reload = useCallback(async () => {
    try {
      setMe(await api<Me>('GET', '/auth/me'));
      setError(undefined);
    } catch (caught) {
      setError(caught);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  if (error instanceof ApiError && error.status === 401) {
    return <Navigate to="/sign-in" replace state={{ from: location.pathname }} />;
  }
  if (error) {
    return <Notice tone="error">{describeError(error)}</Notice>;
  }
  if (!me) return <p aria-busy="true">Loading…</p>;
  return <SessionContext.Provider value={{ me, reload }}>{children}</SessionContext.Provider>;
}

/** Where the person should be, given their session. */
export function homeFor(me: Me): string {
  return me.session.kind === 'choose_tenant' || me.session.kind === 'no_tenant'
    ? '/choose-organisation'
    : '/';
}
