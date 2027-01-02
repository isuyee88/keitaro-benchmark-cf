/**
 * @module web/src/components/JsonViewer
 * #1956 PR-3: Zero-dependency theme-aware JSON viewer & line diff viewer for in-app troubleshooting.
 */
import { useState } from "react";
import { Button, Group, Text } from "@mantine/core";
import { useTranslation } from "react-i18next";
import { computeLineDiff, formatJsonText } from "../lib/json-diff";

export interface JsonViewerProps {
  value: unknown;
  title?: string;
  defaultCollapsed?: boolean;
  maxHeight?: number;
  testId?: string;
}

export function JsonViewer({
  value,
  title,
  defaultCollapsed = false,
  maxHeight = 360,
  testId = "json-viewer",
}: JsonViewerProps) {
  const { t } = useTranslation();
  const [collapsed, setCollapsed] = useState(defaultCollapsed);
  const [copied, setCopied] = useState(false);
  const formatted = formatJsonText(value);

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(formatted);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div className="rounded border border-[var(--tc-border)] bg-[var(--tc-surface-muted)]" data-testid={testId}>
      <Group justify="space-between" px="sm" py="xs" className="border-b border-[var(--tc-border)]">
        <Text size="xs" fw={600} c="dimmed">
          {title ?? "JSON"}
        </Text>
        <Group gap="xs">
          <Button
            type="button"
            variant="subtle"
            size="xs"
            mih={36}
            onClick={() => setCollapsed((c) => !c)}
            data-testid={`${testId}-toggle`}
          >
            {collapsed
              ? t("common.expand", { defaultValue: "Expand" })
              : t("common.collapse", { defaultValue: "Collapse" })}
          </Button>
          <Button
            type="button"
            variant="default"
            size="xs"
            mih={36}
            onClick={() => void handleCopy()}
            data-testid={`${testId}-copy`}
          >
            {copied ? t("common.copied", { defaultValue: "Copied" }) : t("common.copy", { defaultValue: "Copy JSON" })}
          </Button>
        </Group>
      </Group>
      {!collapsed && (
        <pre
          className="m-0 overflow-auto p-3 font-mono text-xs leading-relaxed text-[var(--tc-text)]"
          style={{ maxHeight }}
        >
          {formatted || "—"}
        </pre>
      )}
    </div>
  );
}

export function JsonDiffView({
  before,
  after,
  title,
  maxHeight = 320,
  testId = "json-diff-view",
}: {
  before: unknown;
  after: unknown;
  title?: string;
  maxHeight?: number;
  testId?: string;
}) {
  const lines = computeLineDiff(before, after);
  return (
    <div className="rounded border border-[var(--tc-border)] bg-[var(--tc-surface-muted)]" data-testid={testId}>
      {title && (
        <div className="border-b border-[var(--tc-border)] px-3 py-1.5 text-xs font-semibold text-[var(--tc-muted)]">
          {title}
        </div>
      )}
      <pre className="m-0 overflow-auto p-2 font-mono text-xs leading-relaxed" style={{ maxHeight }}>
        {lines.map((line, idx) => (
          <div
            key={`${idx}-${line.kind}`}
            className={
              line.kind === "add"
                ? "bg-[var(--tc-prof-bg,rgba(46,125,50,0.12))] text-[var(--tc-pos)]"
                : line.kind === "remove"
                  ? "bg-[var(--tc-danger-bg)] text-[var(--tc-neg)]"
                  : "text-[var(--tc-text)]"
            }
          >
            {line.kind === "add" ? "+ " : line.kind === "remove" ? "- " : "  "}
            {line.text}
          </div>
        ))}
      </pre>
    </div>
  );
}
