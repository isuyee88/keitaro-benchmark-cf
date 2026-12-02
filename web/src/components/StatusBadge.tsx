import { Badge } from "@mantine/core";
import React, { type ReactNode } from "react";

const STATUS_TONES: Record<string, string> = {
  active: "green",
  success: "green",
  delivered: "green",
  paused: "yellow",
  attention: "yellow",
  pending: "yellow",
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
  const value = state ?? status ?? "";
  const text = (label ?? value) || "—";
  return (
    <Badge color={STATUS_TONES[value] ?? "blue"} variant="light" size="sm">
      {text}
    </Badge>
  );
}
