import { isRouteErrorResponse, useRouteError } from "react-router";
import { useTranslation } from "react-i18next";

import { Icon } from "./icons";

function isChunkLoadError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return /failed to fetch dynamically imported module|importing a module script failed|loading chunk \d+ failed|failed to fetch module script/i.test(
    error.message,
  );
}

export default function RouteErrorBoundary() {
  const { t } = useTranslation();
  const error = useRouteError();
  const chunkFailure = isChunkLoadError(error);

  if (chunkFailure) {
    return (
      <main
        className="grid min-h-screen place-items-center p-6 text-[var(--tc-text)]"
        role="alert"
        data-testid="route-error-boundary"
      >
        <section className="w-full max-w-lg border border-[var(--tc-border)] bg-[var(--tc-surface)] p-6 shadow-sm">
          <h1 className="text-lg font-semibold">{t("errorBoundary.chunkTitle")}</h1>
          <p className="mt-2 text-sm text-[var(--tc-text-muted)]">{t("errorBoundary.chunkDescription")}</p>
          <button
            className="tc-btn tc-btn-primary mt-5 inline-flex items-center gap-2"
            onClick={() => window.location.reload()}
            type="button"
          >
            <Icon name="refresh" width={18} height={18} />
            {t("errorBoundary.reload")}
          </button>
          <a className="tc-link mt-5 ml-4 inline-block text-sm font-medium" href="/">
            {t("errorBoundary.home")}
          </a>
        </section>
      </main>
    );
  }

  const detail = isRouteErrorResponse(error)
    ? `${error.status} ${error.statusText || t("errorBoundary.title")}`
    : error instanceof Error
      ? error.message
      : null;

  return (
    <main
      className="grid min-h-screen place-items-center p-6 text-[var(--tc-text)]"
      role="alert"
      data-testid="route-error-boundary"
    >
      <section className="w-full max-w-lg border border-[var(--tc-border)] bg-[var(--tc-surface)] p-6 shadow-sm">
        <h1 className="text-lg font-semibold">{t("errorBoundary.title")}</h1>
        {detail ? <p className="mt-2 break-words text-sm text-[var(--tc-text)]">{detail}</p> : null}
        <p className="mt-2 text-sm text-[var(--tc-text-muted)]">{t("errorBoundary.description")}</p>
        <button
          className="mt-5 inline-flex items-center gap-2 rounded-md border border-[var(--tc-border)] px-3 py-2 text-sm font-medium hover:bg-[var(--tc-active)]"
          onClick={() => window.location.reload()}
          type="button"
        >
          <Icon name="refresh" width={18} height={18} />
          {t("errorBoundary.retry")}
        </button>
        <a className="tc-link mt-5 ml-4 inline-block text-sm font-medium" href="/">
          {t("errorBoundary.home")}
        </a>
      </section>
    </main>
  );
}
