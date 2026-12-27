import { type QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, type RenderOptions, type RenderResult, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { type ReactElement, type ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { ToastProvider } from '../components/ui';
import { I18nProvider } from '../hooks/i18n';
import { createAppQueryClient } from '../lib/queryClient';

export interface ProviderRenderOptions extends Omit<RenderOptions, 'wrapper'> {
  readonly route?: string;
}

export interface ProviderRenderResult extends RenderResult {
  readonly queryClient: QueryClient;
}

/**
 * Renders a React element wrapped with all client-side application providers
 * required by HRMS routes and components.
 */
export function renderWithProviders(
  ui: ReactElement,
  { route = '/', ...renderOptions }: ProviderRenderOptions = {},
): ProviderRenderResult {
  const queryClient = createAppQueryClient('test');

  function TestProviders({ children }: { readonly children: ReactNode }) {
    return (
      <QueryClientProvider client={queryClient}>
        <ToastProvider>
          <I18nProvider>
            <MemoryRouter initialEntries={[route]}>{children}</MemoryRouter>
          </I18nProvider>
        </ToastProvider>
      </QueryClientProvider>
    );
  }

  const result = render(ui, { wrapper: TestProviders, ...renderOptions });
  return { ...result, queryClient };
}

/**
 * Runs an axe-core accessibility check on a rendered container and fails with
 * actionable violation summaries when any rule is violated.
 */
export async function expectNoA11yViolations(container: HTMLElement): Promise<void> {
  // JSDOM has no real CSS/layout engine and stubs canvas getContext(); disable
  // color-contrast in JSDOM while enforcing all DOM/ARIA/label rules.
  const results = await axe.run(container, {
    rules: {
      'color-contrast': { enabled: false },
    },
  });
  if (results.violations.length === 0) {
    return;
  }

  const summary = results.violations
    .map((violation) => {
      const targets = violation.nodes.map((node) => node.target.join(' ')).join(', ');
      return `${violation.id} (${violation.impact ?? 'unknown'}): ${violation.help} [${targets}]`;
    })
    .join('\n');

  throw new Error(`Accessibility violation(s) detected:\n${summary}`);
}

export { screen, userEvent, waitFor, within };
