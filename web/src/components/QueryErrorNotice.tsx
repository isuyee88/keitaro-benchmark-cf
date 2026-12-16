/**
 * @module web/src/components/QueryErrorNotice
 * Safe read-query error alert banner with retry action that never leaks upstream error details.
 */
import { useState } from "react";
import { Button } from "@mantine/core";
import { useTranslation } from "react-i18next";
import { ApiError } from "../lib/api";

type QueryScope = "list" | "metrics" | "flows" | "report" | "log";

/**
 * Read failures never expose upstream text or discard the current query to recover.
 */
export default function QueryErrorNotice({
  scope,
  error,
  fetching,
  onRetry,
}: {
  scope: QueryScope;
  error: unknown;
  fetching: boolean;
  onRetry: () => Promise<unknown>;
}) {
  const { t } = useTranslation();
  const [retryError, setRetryError] = useState<unknown>(null);
  const activeError = error ?? retryError;
  if (!activeError) return null;
  const retrying = fetching || retryError !== null;
  const status = activeError instanceof ApiError ? activeError.status : 0;
  const reason =
    status === 401 ? "session" : status === 403 ? "forbidden" : status >= 400 && status < 500 ? "request" : "temporary";
  return (
    <section
      role="alert"
      data-testid={`query-error-${scope}`}
      className="my-3 flex min-w-0 flex-wrap items-center gap-3 rounded border border-[var(--tc-danger-border)] bg-[var(--tc-danger-bg)] p-3 text-sm text-[var(--tc-neg)]"
    >
      <div className="min-w-0 flex-1">
        <p className="font-semibold">{t(`queryError.${scope}`)}</p>
        <p>{t(`queryError.${reason}`)}</p>
      </div>
      {status !== 401 && (
        <Button
          type="button"
          variant="default"
          size="sm"
          className="shrink-0"
          disabled={retrying}
          onClick={async () => {
            setRetryError(activeError);
            try {
              await onRetry();
            } catch {
              // The query owns its error; retain the safe notice if a caller rejects.
            } finally {
              setRetryError(null);
            }
          }}
        >
          {t(retrying ? "queryError.retrying" : "queryError.retry")}
        </Button>
      )}
    </section>
  );
}
