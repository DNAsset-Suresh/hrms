import { useQueryClient } from '@tanstack/react-query';
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import {
  get,
  isDevAuthEnabled,
  post,
  setBearerToken,
  setCsrf,
  setDevIdentityHeader,
  setUnauthenticatedHandler,
} from '../services/api';
import { normalizeAuthMe } from '../services/authAdapter';
import type { Me } from '../types';
import type { DevSessionCreateRequest } from '../types/auth';

export type { Me } from '../types';

export interface AuthContextValue {
  readonly me: Me | null;
  readonly loading: boolean;
  readonly refresh: () => Promise<void>;
  readonly switchDevPersona: (req: DevSessionCreateRequest) => Promise<void>;
  readonly logout: () => Promise<void>;
}

const AuthCtx = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { readonly children: ReactNode }) {
  const [me, setMe] = useState<Me | null>(null);
  const [loading, setLoading] = useState(true);
  const queryClient = useQueryClient();

  const applyAuthenticatedPayload = useCallback((rawPayload: unknown): Me => {
    const normalized = normalizeAuthMe(rawPayload);
    setCsrf(normalized.csrfToken);
    setMe(normalized);
    return normalized;
  }, []);

  const clearSessionState = useCallback(() => {
    setCsrf('');
    setBearerToken('');
    setDevIdentityHeader('');
    queryClient.clear();
    setMe(null);
  }, [queryClient]);

  const refresh = useCallback(async () => {
    try {
      const payload = await get<unknown>('/auth/me');
      applyAuthenticatedPayload(payload);
    } catch {
      setCsrf('');
      setMe(null);
    } finally {
      setLoading(false);
    }
  }, [applyAuthenticatedPayload]);

  useEffect(() => {
    setUnauthenticatedHandler(() => {
      setCsrf('');
      queryClient.clear();
      setMe(null);
    });
    void refresh();
  }, [refresh, queryClient]);

  const switchDevPersona = useCallback(
    async (req: DevSessionCreateRequest) => {
      if (!isDevAuthEnabled()) {
        throw new Error('Development persona switching is disabled outside development/test.');
      }
      const payload = await post<unknown>('/auth/dev-session', req);
      queryClient.clear();
      applyAuthenticatedPayload(payload);
    },
    [applyAuthenticatedPayload, queryClient],
  );

  const logout = useCallback(async () => {
    await post('/auth/logout').catch(() => undefined);
    clearSessionState();
  }, [clearSessionState]);

  return (
    <AuthCtx.Provider value={{ me, loading, refresh, switchDevPersona, logout }}>
      {children}
    </AuthCtx.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthCtx);
  if (ctx === null) {
    throw new Error('useAuth must be used within an AuthProvider.');
  }
  return ctx;
}

/** The signed-in user, or null outside an AuthProvider or before sign-in. */
export function useOptionalMe(): Me | null {
  return useContext(AuthCtx)?.me ?? null;
}

export function useMe(): Me {
  const { me } = useAuth();
  if (me === null) {
    throw new Error('useMe requires an authenticated session.');
  }
  return me;
}
