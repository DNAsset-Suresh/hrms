import { QueryClient } from '@tanstack/react-query';
import { ApiError } from '../services/api';

export type QueryClientMode = 'production' | 'test';

const QUERY_STALE_TIME_MS = 30_000;
const QUERY_GC_TIME_MS = 300_000;

function shouldRetryQuery(failureCount: number, error: unknown): boolean {
  if (error instanceof ApiError && error.status < 500) {
    return false;
  }
  return failureCount < 1;
}

/** Create a tuned TanStack QueryClient shared by runtime entry and Vitest harnesses. */
export function createAppQueryClient(mode: QueryClientMode = 'production'): QueryClient {
  const isTest = mode === 'test';
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: QUERY_STALE_TIME_MS,
        gcTime: QUERY_GC_TIME_MS,
        refetchOnWindowFocus: !isTest,
        retry: isTest ? false : shouldRetryQuery,
      },
      mutations: {
        retry: false,
      },
    },
  });
}
