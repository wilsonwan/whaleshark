import { Component, type ErrorInfo, type ReactNode } from "react";
import { Button } from "../ui/Button";

interface CrashState {
  error: unknown;
}

const nothingThrown: CrashState = { error: undefined };

function errorText(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

/**
  Shows a short message with Reload in place of its children once one of them throws while
  rendering, and logs the error with its component stack. Without it React leaves the window blank.
*/
export class CrashBoundary extends Component<{ children: ReactNode }, CrashState> {
  override state = nothingThrown;

  static getDerivedStateFromError(error: unknown): CrashState {
    return { error: error ?? new Error("Unknown error") };
  }

  override componentDidCatch(error: unknown, info: ErrorInfo) {
    console.error("Whaleshark stopped after an error:", error, info.componentStack);
  }

  override render() {
    if (this.state.error === undefined) return this.props.children;
    return (
      <div
        role="alert"
        className="flex h-dvh flex-col items-center justify-center gap-3 bg-surface p-6 text-center text-primary"
      >
        <p className="text-ui font-medium">Something went wrong and Whaleshark had to stop.</p>
        <p className="max-w-[60ch] text-small break-words text-muted">
          {errorText(this.state.error)}
        </p>
        <Button variant="primary" onClick={() => window.location.reload()}>
          Reload
        </Button>
      </div>
    );
  }
}
