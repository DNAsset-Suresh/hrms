import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { get, post, setCsrf, setUnauthenticatedHandler } from '../services/api';
import type { Me } from '../types';

export type { Me } from '../types';
type Ctx = { me: Me | null; loading: boolean; login: (email: string, password: string) => Promise<void>; logout: () => Promise<void>; refresh: () => Promise<void> };
const AuthCtx = createContext<Ctx>(null as any);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Me | null>(null);
  const [loading, setLoading] = useState(true);
  const qc = useQueryClient();
  const refresh = useCallback(async () => {
    try {
      const m = await get<Me>('/auth/me');
      setCsrf(m.csrfToken);
      setMe(m);
    } catch {
      setMe(null);
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    setUnauthenticatedHandler(() => {
      setMe(null);
      qc.clear();
    });
    refresh();
  }, [refresh, qc]);
  const login = async (email: string, password: string) => {
    const r = await post<{ csrfToken: string }>('/auth/login', { email, password });
    setCsrf(r.csrfToken);
    await refresh();
  };
  const logout = async () => {
    await post('/auth/logout').catch(() => undefined);
    qc.clear();
    setMe(null);
  };
  return <AuthCtx.Provider value={{ me, loading, login, logout, refresh }}>{children}</AuthCtx.Provider>;
}
export const useAuth = () => useContext(AuthCtx);
export function useMe() {
  const { me } = useAuth();
  return me!;
}
