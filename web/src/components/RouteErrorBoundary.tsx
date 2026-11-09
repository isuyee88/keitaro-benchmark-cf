import { isRouteErrorResponse, useRouteError } from "react-router";

import { Icon } from "./icons";

function isChunkLoadError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return /failed to fetch dynamically imported module|importing a module script failed|loading chunk \d+ failed|failed to fetch module script/i.test(
    error.message,
  );
}

export default function RouteErrorBoundary() {
  const error = useRouteError();
  const chunkFailure = isChunkLoadError(error);

  if (chunkFailure) {
    return (
      <main className="grid min-h-screen place-items-center p-6 text-[var(--tc-text)]" role="alert">
        <section className="w-full max-w-lg border border-[var(--tc-border)] bg-[var(--tc-surface)] p-6 shadow-sm">
          <h1 className="text-lg font-semibold">This page could not be loaded</h1>
          <p className="mt-2 text-sm text-[var(--tc-text-muted)]">
            The page files may have changed or the connection may have been interrupted. Reload to try again.
          </p>
          <button
            className="tc-btn tc-btn-primary mt-5 inline-flex items-center gap-2"
            onClick={() => window.location.reload()}
            type="button"
          >
            <Icon name="refresh" width={18} height={18} />
            Reload page
          </button>
        </section>
      </main>
    );
  }

  const message = isRouteErrorResponse(error)
    ? `${error.status} ${error.statusText || "Route error"}`
    : error instanceof Error
      ? error.message
      : "An unexpected error occurred.";

  return (
    <main className="grid min-h-screen place-items-center p-6 text-[var(--tc-text)]" role="alert">
      <section className="w-full max-w-lg border border-[var(--tc-border)] bg-[var(--tc-surface)] p-6 shadow-sm">
        <h1 className="text-lg font-semibold">Unable to display this page</h1>
        <p className="mt-2 break-words text-sm text-[var(--tc-text-muted)]">{message}</p>
      </section>
    </main>
  );
}
