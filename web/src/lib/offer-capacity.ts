import type { OfferCapacity } from "../../../src/lib/offer-capacity";

export type OfferCapacityResolver = (key: string, defaultValue: string, values?: Record<string, unknown>) => string;

export interface OfferCapacityState {
  status: "available";
  value: OfferCapacity;
}

export function offerCapacityText(input: unknown, t?: OfferCapacityResolver): string {
  const label = (key: string, fallback: string, values?: Record<string, unknown>): string =>
    t ? t(`offerCapacity.${key}`, fallback, values) : fallback;
  if (!input || typeof input !== "object") return label("unavailable", "Unavailable");
  const state = input as Partial<OfferCapacityState>;
  if (state.status !== "available" || !state.value || typeof state.value.enabled !== "boolean")
    return label("unavailable", "Unavailable");
  if (!state.value.enabled) return label("disabled", "Disabled");
  const windows = [
    ["Day", state.value.day, "dayLeft"],
    ["Total", state.value.total, "totalLeft"],
  ] as const;
  const labels: string[] = [];
  for (const [name, value, key] of windows) {
    if (!value || !Number.isSafeInteger(value.used) || value.used < 0) return label("unavailable", "Unavailable");
    if (value.limit === null && value.remaining === null) continue;
    if (
      !Number.isSafeInteger(value.limit) ||
      value.limit! < 0 ||
      !Number.isSafeInteger(value.remaining) ||
      value.remaining! < 0
    )
      return label("unavailable", "Unavailable");
    labels.push(
      label(key, `${name} ${value.remaining} / ${value.limit} left`, {
        remaining: value.remaining,
        limit: value.limit,
      }),
    );
  }
  return [
    ...(state.value.exhausted ? [label("exhausted", "Exhausted")] : []),
    ...(labels.length ? labels : [label("unlimited", "Unlimited")]),
  ].join(" · ");
}
