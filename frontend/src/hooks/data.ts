import { useMutation, useQuery, useQueryClient, type QueryKey } from '@tanstack/react-query';
import { useCallback, useState } from 'react';
import { useToast } from '../components/ui';
import { get } from '../services/api';

/** GET with caching; key defaults to `['api', path]` for predictable invalidation. */
export function useGet<T = unknown>(
  path: string | null,
  opts: {
    readonly key?: QueryKey;
    readonly enabled?: boolean;
    readonly headers?: Readonly<Record<string, string>>;
  } = {},
) {
  return useQuery<T>({
    queryKey: opts.key ?? ['api', path],
    queryFn: () => get<T>(path!, opts.headers),
    enabled: Boolean(path) && opts.enabled !== false,
  });
}

export interface ActionOptions {
  readonly invalidateKey?: QueryKey;
}

/** Runs a mutation, invalidates target query key (default `['api']`), and displays an optional toast. */
export function useAction() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const { mutateAsync } = useMutation({ mutationFn: async (fn: () => Promise<unknown>) => fn() });

  return useCallback(
    async <R,>(fn: () => Promise<R>, success?: string, opts?: ActionOptions): Promise<R> => {
      const result = (await mutateAsync(fn)) as R;
      await queryClient.invalidateQueries({ queryKey: opts?.invalidateKey ?? ['api'] });
      if (success) toast(success);
      return result;
    },
    [mutateAsync, queryClient, toast],
  );
}

/** Holds which dialog is open: `const [dlg, open, close] = useDialog<...>()`. */
export function useDialog<T = unknown>() {
  const [state, setState] = useState<T | null>(null);
  const open = useCallback((value: T) => setState(value), []);
  const close = useCallback(() => setState(null), []);
  return [state, open, close] as const;
}
