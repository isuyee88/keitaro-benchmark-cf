/**
 * @module web/src/components/ui-blocks/EmptyOrErrorState
 * Issue #1641 Step 5: shared empty/error state that keeps "no matching records" visually and
 * semantically distinct from "request/link failure" (role, copy, actions and data-state-kind).
 */
import { Button, Group, Paper, Stack, Text } from "@mantine/core";

/** State variant: empty result set vs request/link error. */
export type EmptyOrErrorKind = "empty" | "error";

/** Props for {@link EmptyOrErrorState}. */
export interface EmptyOrErrorStateProps {
  kind: EmptyOrErrorKind;
  title: string;
  description?: string;
  /** Primary action (e.g. retry on error, reset filters on empty). */
  actionLabel?: string;
  onAction?: () => void;
  /** Optional secondary action rendered as a subtle button. */
  secondaryActionLabel?: string;
  onSecondaryAction?: () => void;
  testId?: string;
  className?: string;
}

const KIND_CLASS: Record<EmptyOrErrorKind, string> = {
  empty: "border-[var(--tc-border)] bg-[var(--tc-surface-muted)] text-[var(--tc-text-muted)]",
  error: "border-[var(--tc-danger-border)] bg-[var(--tc-danger-bg)] text-[var(--tc-neg)]",
};

/**
 * Renders a tokenized state panel. Error uses `role="alert"`; empty uses `role="status"`.
 * Callers own the localized copy; the component only owns semantics, layout and actions.
 */
export function EmptyOrErrorState({
  kind,
  title,
  description,
  actionLabel,
  onAction,
  secondaryActionLabel,
  onSecondaryAction,
  testId,
  className,
}: EmptyOrErrorStateProps) {
  const isError = kind === "error";
  const showPrimary = Boolean(actionLabel && onAction);
  const showSecondary = Boolean(secondaryActionLabel && onSecondaryAction);
  return (
    <Paper
      component="section"
      role={isError ? "alert" : "status"}
      data-testid={testId ?? `ui-state-${kind}`}
      data-state-kind={kind}
      className={`min-w-0 rounded-md border p-3 text-sm ${KIND_CLASS[kind]} ${className ?? ""}`.trim()}
    >
      <Stack gap="xs" align="flex-start">
        <Text component="p" fw={600} className={isError ? "text-[var(--tc-neg)]" : "text-[var(--tc-text)]"}>
          {title}
        </Text>
        {description ? (
          <Text component="p" size="sm" className="min-w-0 text-[var(--tc-text-muted)] [overflow-wrap:anywhere]">
            {description}
          </Text>
        ) : null}
        {showPrimary || showSecondary ? (
          <Group gap="xs" wrap="wrap">
            {showPrimary ? (
              <Button type="button" size="sm" variant="default" onClick={onAction}>
                {actionLabel}
              </Button>
            ) : null}
            {showSecondary ? (
              <Button type="button" size="sm" variant="subtle" onClick={onSecondaryAction}>
                {secondaryActionLabel}
              </Button>
            ) : null}
          </Group>
        ) : null}
      </Stack>
    </Paper>
  );
}
