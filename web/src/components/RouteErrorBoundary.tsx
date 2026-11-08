import { isRouteErrorResponse, useRouteError } from "react-router";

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
      <main className="grid min-h-screen place-items-center bg-slate-50 p-6 text-slate-900" role="alert">
        <section className="w-full max-w-lg rounded border border-slate-200 bg-white p-6 shadow-sm">
          <h1 className="text-lg font-semibold">This page could not be loaded</h1>
          <p className="mt-2 text-sm text-slate-600">
            The page files may have changed or the connection may have been interrupted. Reload to try again.
          </p>
          <button
            className="mt-5 inline-flex min-h-10 items-center gap-2 rounded bg-blue-700 px-4 text-sm font-medium text-white hover:bg-blue-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
            onClick={() => window.location.reload()}
            type="button"
          >
            <span aria-hidden="true">↻</span>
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
    <main className="grid min-h-screen place-items-center bg-slate-50 p-6 text-slate-900" role="alert">
      <section className="w-full max-w-lg rounded border border-slate-200 bg-white p-6 shadow-sm">
        <h1 className="text-lg font-semibold">Unable to display this page</h1>
        <p className="mt-2 break-words text-sm text-slate-600">{message}</p>
      </section>
    </main>
  );
}
