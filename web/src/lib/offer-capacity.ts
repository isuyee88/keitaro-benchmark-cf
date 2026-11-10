import type { OfferCapacity } from "../../../src/lib/offer-capacity";

export interface OfferCapacityState {
  status: "available";
  value: OfferCapacity;
}

export function offerCapacityText(input: unknown): string {
  if (!input || typeof input !== "object") return "Unavailable";
  const state = input as Partial<OfferCapacityState>;
  if (state.status !== "available" || !state.value || typeof state.value.enabled !== "boolean") return "Unavailable";
  if (!state.value.enabled) return "Disabled";
  const windows = [
    ["Day", state.value.day],
    ["Total", state.value.total],
  ] as const;
  const labels: string[] = [];
  for (const [name, value] of windows) {
    if (!value || !Number.isSafeInteger(value.used) || value.used < 0) return "Unavailable";
    if (value.limit === null && value.remaining === null) continue;
    if (
      !Number.isSafeInteger(value.limit) ||
      value.limit! < 0 ||
      !Number.isSafeInteger(value.remaining) ||
      value.remaining! < 0
    )
      return "Unavailable";
    labels.push(`${name} ${value.remaining} / ${value.limit} left`);
  }
  return [...(state.value.exhausted ? ["Exhausted"] : []), ...(labels.length ? labels : ["Unlimited"])].join(" · ");
}
