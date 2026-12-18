import type { ReactNode } from "react";
import { ActionIcon, Button, Group, Pagination, Text } from "@mantine/core";

import { Icon } from "./icons";
import StackedSelect from "./StackedSelect";
import { createPrefetchHandlers } from "../lib/prefetch";
import { useTranslation } from "react-i18next";

/**
 * Shared pager for logs and reports.
 * Cursor mode (`total` omitted) keeps prev/next only; offset mode adds page numbers and edges.
 */
export default function MantinePager({
  pageSize,
  pageSizeOptions = [25, 50, 100],
  onPageSize,
  from,
  to,
  total,
  hasPrev,
  hasNext,
  onPrev,
  onNext,
  onPrefetchPrev,
  onPrefetchNext,
  onExport,
  exportDisabled,
  exportLabel,
  page,
  onPage,
  testId = "pagination",
  rangeTestId = "page-range",
  prevLabel,
  nextLabel,
  pageSizeLabel,
  rangeSeparator,
  showExport = true,
  exportExtra,
  zeroRange,
  sticky = false,
}: {
  pageSize: number;
  pageSizeOptions?: number[];
  onPageSize: (n: number) => void;
  from: number;
  to: number;
  total?: number;
  hasPrev: boolean;
  hasNext: boolean;
  onPrev: () => void;
  onNext: () => void;
  onPrefetchPrev?: () => void;
  onPrefetchNext?: () => void;
  onExport: () => void;
  exportDisabled?: boolean;
  exportLabel?: string;
  /** 1-based page for offset pagination; omitted for cursor pagination. */
  page?: number;
  onPage?: (page: number) => void;
  testId?: string;
  rangeTestId?: string;
  prevLabel?: string;
  nextLabel?: string;
  pageSizeLabel?: string;
  rangeSeparator?: "en" | "spaced";
  showExport?: boolean;
  exportExtra?: ReactNode;
  zeroRange?: string;
  sticky?: boolean;
}) {
  const { t } = useTranslation();
  const separator = rangeSeparator === "spaced" ? " - " : rangeSeparator === "en" ? "–" : total != null ? " - " : "–";
  const ofLabel = t("common.of", { defaultValue: "of" });
  const rangeText =
    total != null
      ? total === 0
        ? (zeroRange ?? "")
        : `${from}${separator}${to} ${ofLabel} ${total}`
      : to > 0
        ? `${from}${separator}${to}`
        : "";
  const pages = total != null ? Math.max(1, Math.ceil(total / pageSize)) : 1;
  const cursor = total == null || !page || !onPage;
  const previous = prevLabel ?? t("common.previousPage", { defaultValue: "Previous page" });
  const following = nextLabel ?? t("common.nextPage", { defaultValue: "Next page" });
  const sizeLabel = pageSizeLabel ?? t("common.itemsPerPage", { defaultValue: "Items per page" });

  const pager = (
    <Group
      gap="xs"
      wrap="wrap"
      mt="sm"
      className="tc-pager"
      data-testid={testId}
      data-mantine-pager={cursor ? "cursor" : "offset"}
    >
      {cursor ? (
        <>
          <ActionIcon
            variant="default"
            size="md"
            aria-label={previous}
            disabled={!hasPrev}
            onClick={onPrev}
            {...(hasPrev && onPrefetchPrev ? createPrefetchHandlers(onPrefetchPrev) : {})}
          >
            <Icon name="chevron" width={14} height={14} className="rotate-180" />
          </ActionIcon>
          <ActionIcon
            variant="default"
            size="md"
            aria-label={following}
            disabled={!hasNext}
            onClick={onNext}
            {...(hasNext && onPrefetchNext ? createPrefetchHandlers(onPrefetchNext) : {})}
          >
            <Icon name="chevron" width={14} height={14} />
          </ActionIcon>
        </>
      ) : (
        <Pagination
          className="tc-pagination"
          total={pages}
          value={page}
          onChange={onPage}
          withEdges
          size="sm"
          getControlProps={(control) =>
            control === "first"
              ? { "aria-label": t("common.firstPage", { defaultValue: "First page" }) }
              : control === "last"
                ? { "aria-label": t("common.lastPage", { defaultValue: "Last page" }) }
                : control === "previous"
                  ? {
                      "aria-label": previous,
                      ...(hasPrev && onPrefetchPrev ? createPrefetchHandlers(onPrefetchPrev) : {}),
                    }
                  : {
                      "aria-label": following,
                      ...(hasNext && onPrefetchNext ? createPrefetchHandlers(onPrefetchNext) : {}),
                    }
          }
        />
      )}
      <StackedSelect
        aria-label={sizeLabel}
        data={pageSizeOptions.map((n) => String(n))}
        value={String(pageSize)}
        allowDeselect={false}
        w={96}
        size="xs"
        onChange={(value) => value && onPageSize(Number(value))}
      />
      <Text size="xs" ml={4} data-testid={rangeTestId} style={{ color: "var(--tc-text-muted)" }}>
        {rangeText}
      </Text>
      {showExport && (
        <Group gap="xs" ml="auto" wrap="wrap">
          {exportExtra}
          <Button variant="default" size="xs" data-testid="export" disabled={exportDisabled} onClick={onExport}>
            {exportLabel ?? t("common.export", { defaultValue: "Export" })}
          </Button>
        </Group>
      )}
    </Group>
  );
  if (!sticky) return pager;
  return (
    <div className="sticky bottom-0 z-10 mt-auto border-t border-[var(--tc-border)] bg-[var(--tc-bg)] py-2">
      {pager}
    </div>
  );
}
