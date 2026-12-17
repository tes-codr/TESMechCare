import { useEffect, useState } from 'react';
import { useLocation } from 'react-router';

// Link tokens (M1-8): emails carry them in the URL fragment (#token=…), which browsers never
// send to a server. The page reads the token once, removes it from the address bar so it does
// not stay in history or get copied with the URL, and sends it only in a POST body. Opening a
// link changes nothing on the server. A token handed over in router state (after signing in
// to accept an invitation) is used the same way.

export function tokenFromHash(hash: string): string | undefined {
  const match = /(?:^#|&)token=([^&]+)/.exec(hash);
  if (!match?.[1]) return undefined;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return undefined;
  }
}

export function useLinkToken(): string | undefined {
  const location = useLocation();
  const [token] = useState(
    () => tokenFromHash(location.hash) ?? (location.state as { token?: string } | null)?.token,
  );
  useEffect(() => {
    if (location.hash.includes('token=')) {
      window.history.replaceState(window.history.state, '', location.pathname);
    }
  }, [location.hash, location.pathname]);
  return token;
}
