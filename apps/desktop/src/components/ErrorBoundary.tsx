import { Component, type ErrorInfo, type ReactNode } from "react";
import { Button } from "@saras/ui";
import { flushAllRecovery } from "../documents";

interface State {
  error: Error | null;
}

/**
 * Last line of defence for rendering bugs: shows the error instead of a
 * blank window. Unsaved buffers live outside React and are flushed to the
 * recovery store before reloading, so no text is lost.
 */
export class ErrorBoundary extends Component<{ children: ReactNode }, State> {
  override state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error("Render error", error, info.componentStack);
    void flushAllRecovery();
  }

  override render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="fatal">
        <h1>Something went wrong</h1>
        <p>The interface hit an unexpected error. Your unsaved changes have been kept and will be restored after reloading.</p>
        <pre className="fatal__detail">{this.state.error.message}</pre>
        <div style={{ display: "flex", gap: 8 }}>
          <Button
            variant="primary"
            onClick={async () => {
              await flushAllRecovery();
              window.location.reload();
            }}
          >
            Reload Window
          </Button>
          <Button onClick={() => this.setState({ error: null })}>Try to Continue</Button>
        </div>
      </div>
    );
  }
}
