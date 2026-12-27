import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { type RequestHandler } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll } from 'vitest';

/**
 * Shared baseline MSW server. Defaults to strict empty handlers so unmocked
 * network calls fail loudly per test isolation rules.
 */
export const handlers: readonly RequestHandler[] = [];

export const server = setupServer(...handlers);

beforeAll(() => {
  server.listen({ onUnhandledFrame: 'error' });
});

afterEach(() => {
  cleanup();
  server.resetHandlers();
});

afterAll(() => {
  server.close();
});
