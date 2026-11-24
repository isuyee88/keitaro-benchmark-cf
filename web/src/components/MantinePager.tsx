import { ActionIcon, Button, Group, Pagination, Select, Text } from "@mantine/core";

import { Icon } from "./icons";
import { L } from "../lib/ui-label";
import { useTranslation } from "react-i18next";

/**
 * Shared pager for logs and reports.
 * Cursor mode (`total` omitted) keeps prev/next only; offset mode adds page numbers and edges.
 */
export default function MantinePager({
  pageSize,
  pageSizeOptions = [25, 100],
  onPageSize,
  from,
  to,
  total,
  hasPrev,
  hasNext,
  onPrev,
  onNext,
  onExport,
  exportDisabled,
  exportLabel = "Export",
  page,
  onPage,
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
  onExport: () => void;
  exportDisabled?: boolean;
  exportLabel?: string;
  /** 1-based page for offset pagination; omitted for cursor pagination. */
  page?: number;
  onPage?: (page: number) => void;
}) {
  useTranslation();
  const rangeText = total != null ? (total === 0 ? "" : `${from} - ${to} of ${total}`) : to > 0 ? `${from}–${to}` : "";
  const pages = total != null ? Math.max(1, Math.ceil(total / pageSize)) : 1;
  const cursor = total == null || !page || !onPage;

  return (
    <Group gap="xs" wrap="wrap" mt="sm" data-testid="pagination" data-mantine-pager={cursor ? "cursor" : "offset"}>
      {cursor ? (
        <>
          <ActionIcon
            variant="default"
            size="md"
            aria-label={L("上一页")}
            disabled={!hasPrev}
            onClick={onPrev}
          >
            <Icon name="chevron" width={14} height={14} className="rotate-180" />
          </ActionIcon>
          <ActionIcon variant="default" size="md" aria-label={L("下一页")} disabled={!hasNext} onClick={onNext}>
            <Icon name="chevron" width={14} height={14} />
          </ActionIcon>
        </>
      ) : (
        <Pagination
          total={pages}
          value={page}
          onChange={onPage}
          withEdges
          size="sm"
          getControlProps={(control) =>
            control === "first"
              ? { "aria-label": "First page" }
              : control === "last"
                ? { "aria-label": "Last page" }
                : control === "previous"
                  ? { "aria-label": L("上一页") }
                  : { "aria-label": L("下一页") }
          }
        />
      )}
      <Select
        aria-label={L("每页条数")}
        data={pageSizeOptions.map((n) => String(n))}
        value={String(pageSize)}
        allowDeselect={false}
        w={96}
        size="xs"
        onChange={(value) => value && onPageSize(Number(value))}
      />
      <Text size="xs" ml={4} data-testid="page-range" style={{ color: "var(--tc-muted)" }}>
        {rangeText}
      </Text>
      <Button
        variant="default"
        size="xs"
        ml="auto"
        data-testid="export"
        disabled={exportDisabled}
        onClick={onExport}
      >
        {L(exportLabel)}
      </Button>
    </Group>
  );
}