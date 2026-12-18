import { Badge } from "@mantine/core";
import React, { type ReactNode } from "react";
import { useTranslation } from "react-i18next";

const STATUS_TONES: Record<string, string> = {
  active: "green",
  success: "green",
  succeeded: "green",
  delivered: "green",
  paused: "yellow",
  attention: "yellow",
  pending: "yellow",
  waiting: "yellow",
  retry_pending: "yellow",
  in_flight: "yellow",
  archived: "gray",
  inactive: "gray",
  failed: "red",
  error: "red",
  blocked: "red",
};

export interface StatusBadgeProps {
  state?: string | null;
  status?: string | null;
  label?: ReactNode;
}

/**
 * Standard renderer for an entity state / status column (#676): a Mantine `Badge`
 * whose color is derived from well-known state values (fallback blue). `state` wins over `status`.
 */
export default function StatusBadge({ state, status, label }: StatusBadgeProps) {
  const { t } = useTranslation();
  const value = state ?? status ?? "";
  // #1549: known state values are localized; unknown values and explicit labels pass through.
  const text = label ?? (value ? t(`state.${value}`, { defaultValue: value }) : "");
  const display = text || "—";
  return (
    <Badge color={STATUS_TONES[value] ?? "blue"} variant="light" size="sm">
      {display}
    </Badge>
  );
}
