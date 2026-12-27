import { Component, type ErrorInfo, type ReactNode } from 'react';

export interface ErrorBoundaryProps {
  readonly children: ReactNode;
  readonly fallback?: ReactNode;
  readonly title?: string;
  readonly message?: string;
  readonly onError?: (error: Error, info: ErrorInfo) => void;
  readonly onReset?: () => void;
}

interface ErrorBoundaryState {
  readonly hasError: boolean;
}

const DEFAULT_TITLE = 'Something went wrong';
const DEFAULT_MESSAGE = 'This section could not be displayed. Try reloading or returning to the previous page.';

/**
 * Catches unexpected rendering errors in descendant React trees without
 * exposing raw internal error messages or stack traces to end users.
 */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  public override state: ErrorBoundaryState = { hasError: false };

  public static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  public override componentDidCatch(error: Error, info: ErrorInfo): void {
    this.props.onError?.(error, info);
  }

  private readonly handleReset = (): void => {
    this.setState({ hasError: false });
    this.props.onReset?.();
  };

  public override render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    if (this.props.fallback !== undefined) {
      return this.props.fallback;
    }

    const heading = this.props.title ?? DEFAULT_TITLE;
    const body = this.props.message ?? DEFAULT_MESSAGE;

    return (
      <section className="card" role="alert" aria-live="assertive">
        <h2>{heading}</h2>
        <p>{body}</p>
        <button type="button" className="btn primary" onClick={this.handleReset}>
          Try again
        </button>
      </section>
    );
  }
}
