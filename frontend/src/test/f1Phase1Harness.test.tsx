import { describe, expect, it, vi } from 'vitest';
import { http, HttpResponse } from 'msw';
import { useState } from 'react';
import { ErrorBoundary } from '../components/ErrorBoundary';
import { server } from './setup';
import {
  expectNoA11yViolations,
  renderWithProviders,
  screen,
  userEvent,
} from './testUtils';

function ThrowingWidget({ shouldThrow }: { shouldThrow: boolean }) {
  if (shouldThrow) {
    throw new Error('Sensitive internal stack detail');
  }
  return <p>Healthy widget content</p>;
}

function RecoverableHarness() {
  const [broken, setBroken] = useState(true);
  return (
    <ErrorBoundary
      onReset={() => {
        setBroken(false);
      }}
    >
      <ThrowingWidget shouldThrow={broken} />
    </ErrorBoundary>
  );
}

describe('F1 Phase 1 — Test harness, MSW, Axe & ErrorBoundary', () => {
  it('renders UI inside application providers and passes axe checks', async () => {
    // Arrange & Act
    const { container } = renderWithProviders(
      <main>
        <h1>HRMS Foundation</h1>
        <label htmlFor="employee-search">Search employee</label>
        <input id="employee-search" type="search" />
      </main>,
      { route: '/employees' },
    );

    // Assert
    expect(
      screen.getByRole('heading', { name: 'HRMS Foundation' }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Search employee')).toBeInTheDocument();
    await expectNoA11yViolations(container);
  });

  it('intercepts mocked API responses through MSW', async () => {
    // Arrange
    server.use(
      http.get('/api/v1/health', () =>
        HttpResponse.json({ status: 'ok', service: 'hrms-fastapi' }),
      ),
    );

    // Act
    const response = await fetch('/api/v1/health');
    const payload: unknown = await response.json();

    // Assert
    expect(response.status).toBe(200);
    expect(payload).toEqual({ status: 'ok', service: 'hrms-fastapi' });
  });

  it('fails loudly when an unmocked request bypasses MSW handlers', async () => {
    // Arrange — capture MSW's loud error log without polluting test output
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    let caughtError: unknown = null;
    let loggedText = '';

    try {
      // Act
      try {
        await fetch('http://localhost/api/v1/unmocked-endpoint');
      } catch (error: unknown) {
        caughtError = error;
      }
      loggedText = errorSpy.mock.calls.flat().map(String).join(' ');
    } finally {
      errorSpy.mockRestore();
    }

    // Assert
    expect(caughtError).toBeInstanceOf(Error);
    expect(loggedText).toContain('intercepted a request without a matching request handler');
    expect(loggedText).toContain('Error');
  });

  it('catches render errors in ErrorBoundary without leaking internals and supports accessible recovery', async () => {
    // Arrange
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const onError = vi.fn();
    const user = userEvent.setup();

    try {
      const { container } = renderWithProviders(
        <ErrorBoundary onError={onError}>
          <ThrowingWidget shouldThrow />
        </ErrorBoundary>,
      );

      // Assert fallback is accessible and hides internal message
      const alert = screen.getByRole('alert');
      expect(alert).toBeInTheDocument();
      expect(alert).not.toHaveTextContent('Sensitive internal stack detail');
      expect(onError).toHaveBeenCalledTimes(1);
      await expectNoA11yViolations(container);

      // Act — render recoverable harness and trigger reset
      renderWithProviders(<RecoverableHarness />);
      await user.click(
        screen.getAllByRole('button', { name: /try again/i })[1]!,
      );

      // Assert recovery
      expect(screen.getByText('Healthy widget content')).toBeInTheDocument();
    } finally {
      consoleSpy.mockRestore();
    }
  });

  it('flags accessibility violations cleanly via expectNoA11yViolations', async () => {
    // Arrange
    const { container } = renderWithProviders(
      <button type="button" aria-label="" />,
    );

    // Act & Assert
    await expect(expectNoA11yViolations(container)).rejects.toThrow(
      /accessibility violation/i,
    );
  });
});
