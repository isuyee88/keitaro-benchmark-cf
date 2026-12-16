import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { apiFetch } from "../lib/api";
import { refreshEntityCache } from "../lib/entity-cache";

export default function FlowFavouriteButton({
  flowId,
  flowName,
  isFavourite,
}: {
  flowId: string;
  flowName?: string;
  isFavourite: boolean;
}) {
  const { t } = useTranslation();
  const tr = (key: string, defaultValue: string, values?: Record<string, unknown>): string =>
    t(key, defaultValue, values ?? {});
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationFn: () =>
      apiFetch(`/api/admin/flows/${encodeURIComponent(flowId)}/favourite`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ is_favourite: !isFavourite }),
      }),
    onSuccess: () => refreshEntityCache(queryClient, "flows", [flowId]),
  });
  const action = isFavourite
    ? tr("flowFavourite.remove", "Remove favourite")
    : tr("flowFavourite.add", "Add favourite");
  const name = flowName ?? flowId;
  const ariaLabel = isFavourite
    ? tr("flowFavourite.removeAria", "Remove favourite {{name}}", { name })
    : tr("flowFavourite.addAria", "Add favourite {{name}}", { name });
  return (
    <span className="inline-flex items-center gap-1">
      <button
        type="button"
        className="tc-icon-btn inline-flex items-center justify-center rounded hover:bg-[var(--tc-active)]"
        aria-label={ariaLabel}
        aria-pressed={isFavourite}
        title={action}
        data-testid={`flow-favourite-${flowId}`}
        disabled={mutation.isPending}
        onClick={() => mutation.mutate()}
      >
        <span aria-hidden="true" className={isFavourite ? "text-amber-500" : "text-[var(--tc-muted)]"}>
          {isFavourite ? "★" : "☆"}
        </span>
      </button>
      {mutation.isError && (
        <span role="alert" className="text-xs text-[var(--tc-neg)]">
          {mutation.error instanceof Error
            ? mutation.error.message
            : tr("flowFavourite.saveFailed", "Unable to save favourite")}
        </span>
      )}
    </span>
  );
}
