import i18n from "@/i18n";
import { Component, type ErrorInfo, type ReactNode } from "react";
import { AlertTriangle } from "lucide-react";

interface Props { children: ReactNode; fallback?: ReactNode; }
interface State { hasError: boolean; error?: Error; }

export class ErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false };

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("ErrorBoundary caught an error", error, info.componentStack);
  }

  private reset = () => {
    this.setState({ hasError: false, error: undefined });
  };

  render() {
    if (this.state.hasError) {
      return this.props.fallback ?? (
        <div role="alert" className="flex flex-wrap items-center gap-2 p-4 rounded-lg border border-destructive/30 bg-destructive/5 text-sm text-destructive">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>{this.state.error?.message || i18n.t("errorBoundary.somethingWrong")}</span>
          <button type="button" onClick={this.reset} className="rounded-md border px-2 py-1 text-xs hover:bg-muted">
            {i18n.t("messageBubble.retry")}
          </button>
          <button type="button" onClick={() => window.location.reload()} className="rounded-md border px-2 py-1 text-xs hover:bg-muted">
            {i18n.t("connection.reload")}
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}
