import { useMutation, useQuery, useQueryClient, type QueryKey } from '@tanstack/react-query';
import { useCallback, useState } from 'react';
import { get } from '../services/api';
import { useToast } from '../components/ui';

/** GET with caching; key defaults to the path so related invalidations are simple. */
export function useGet<T = any>(path: string | null, opts: { key?: QueryKey; enabled?: boolean } = {}) {
  return useQuery<T>({ queryKey: opts.key ?? ['api', path], queryFn: () => get<T>(path!), enabled: !!path && opts.enabled !== false });
}

/** Runs a mutation, invalidates all API data (simple and correct), and toasts the outcome. */
export function useAction() {
  const qc = useQueryClient();
  const toast = useToast();
  const m = useMutation({ mutationFn: async (fn: () => Promise<unknown>) => fn() });
  return async <R,>(fn: () => Promise<R>, success?: string): Promise<R> => {
    const r = (await m.mutateAsync(fn)) as R;
    await qc.invalidateQueries({ queryKey: ['api'] });
    if (success) toast(success);
    return r;
  };
}

/** Holds which dialog is open: `const [dlg, open, close] = useDialog<...>()`. */
export function useDialog<T = any>() {
  const [state, setState] = useState<T | null>(null);
  const open = useCallback((v: T) => setState(v), []);
  const close = useCallback(() => setState(null), []);
  return [state, open, close] as const;
}
