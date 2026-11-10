import { useMutation, useQueryClient } from "@tanstack/react-query";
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
  const action = isFavourite ? "Remove favourite" : "Add favourite";
  return (
    <span className="inline-flex items-center gap-1">
      <button
        type="button"
        className="tc-icon-btn inline-flex h-7 w-7 items-center justify-center rounded hover:bg-[var(--tc-active)]"
        aria-label={`${action} ${flowName ?? flowId}`}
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
          {mutation.error instanceof Error ? mutation.error.message : "Unable to save favourite"}
        </span>
      )}
    </span>
  );
}
