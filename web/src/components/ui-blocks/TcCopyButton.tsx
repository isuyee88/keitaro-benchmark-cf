/**
 * @module web/src/components/ui-blocks/TcCopyButton
 * Reusable Mantine CopyButton + Tooltip feedback primitive with green "Copied" success state.
 */
import type { ReactElement } from "react";
import { ActionIcon, Button, CopyButton, Tooltip, type ActionIconProps, type ButtonProps } from "@mantine/core";
import { useTranslation } from "react-i18next";
import { Icon, type IconName } from "../icons";

/** Props for {@link TcCopyButton}. */
export interface TcCopyButtonProps {
  /** Text written to the clipboard when clicked. */
  value: string;
  /** Reset delay in ms after a successful copy (defaults to 1500ms). */
  timeout?: number;
  /** Render as a labeled Mantine Button or a compact ActionIcon. */
  mode?: "button" | "icon";
  /** Button label when idle (only used in `mode="button"`). */
  label?: string;
  /** Label / tooltip shown while `copied` is true (defaults to localized "Copied"). */
  copiedLabel?: string;
  /** Tooltip shown when idle. */
  tooltip?: string;
  /** Icon shown when idle (defaults to `"copy"`). */
  iconName?: IconName;
  /** Mantine variant when idle (defaults to `"default"`). */
  variant?: ButtonProps["variant"];
  /** Mantine size (defaults to `"sm"`). */
  size?: ButtonProps["size"] | ActionIconProps["size"];
  disabled?: boolean;
  ariaLabel?: string;
  title?: string;
  testId?: string;
  className?: string;
  /** Optional callback invoked after copy is triggered. */
  onCopied?: () => void;
}

function withOptionalTooltip(tooltip: string | undefined, element: ReactElement) {
  return tooltip ? (
    <Tooltip label={tooltip} withArrow position="top">
      {element}
    </Tooltip>
  ) : (
    element
  );
}

/**
 * Unified copy-to-clipboard button built on Mantine `CopyButton` + `Tooltip`.
 * Transitions to a green check / `"Copied"` state for `timeout` ms (default 1500ms).
 */
export function TcCopyButton({
  value,
  timeout = 1500,
  mode = "button",
  label,
  copiedLabel,
  tooltip,
  iconName = "copy",
  variant = "default",
  size = "sm",
  disabled = false,
  ariaLabel,
  title,
  testId,
  className,
  onCopied,
}: TcCopyButtonProps) {
  const { t } = useTranslation();
  const resolvedCopied = copiedLabel ?? t("common.copied", { defaultValue: "Copied" });
  const resolvedIdleLabel = label ?? t("common.copy", { defaultValue: "Copy" });

  return (
    <CopyButton value={value} timeout={timeout}>
      {({ copied, copy }) => {
        const handleCopy = () => {
          if (disabled) return;
          copy();
          onCopied?.();
        };
        const tip = copied ? resolvedCopied : tooltip;
        if (mode === "icon") {
          return withOptionalTooltip(
            tip,
            <ActionIcon
              type="button"
              variant={copied ? "light" : variant}
              color={copied ? "green" : "gray"}
              size={size}
              disabled={disabled}
              aria-label={ariaLabel ?? resolvedIdleLabel}
              title={title}
              data-testid={testId}
              data-copied={copied ? "true" : "false"}
              className={className}
              onClick={handleCopy}
            >
              <Icon name={copied ? "check" : iconName} width={15} height={15} />
            </ActionIcon>,
          );
        }
        return withOptionalTooltip(
          tip,
          <Button
            type="button"
            variant={copied ? "light" : variant}
            color={copied ? "green" : undefined}
            size={size as ButtonProps["size"]}
            disabled={disabled}
            aria-label={ariaLabel}
            title={title}
            data-testid={testId}
            data-copied={copied ? "true" : "false"}
            className={className}
            leftSection={<Icon name={copied ? "check" : iconName} width={14} height={14} />}
            onClick={handleCopy}
          >
            {copied ? resolvedCopied : resolvedIdleLabel}
          </Button>,
        );
      }}
    </CopyButton>
  );
}
