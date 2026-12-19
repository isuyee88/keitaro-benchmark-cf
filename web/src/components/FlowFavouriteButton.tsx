/**
 * @module web/src/components/FlowFavouriteButton
 * Flow 收藏星标切换按钮组件。
 */
import { ActionIcon } from "@mantine/core";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { apiFetch } from "../lib/api";
import { refreshEntityCache } from "../lib/entity-cache";
import { safeErrorMessage } from "../lib/safe-error";

/** 切换指定 Flow 的收藏状态并同步实体缓存。 */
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
      <ActionIcon
        type="button"
        variant="subtle"
        color={isFavourite ? "yellow" : "gray"}
        size="sm"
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
      </ActionIcon>
      {mutation.isError && (
        <span role="alert" className="text-xs text-[var(--tc-neg)]">
          {safeErrorMessage(mutation.error, tr("flowFavourite.saveFailed", "Unable to save favourite"))}
        </span>
      )}
    </span>
  );
}
