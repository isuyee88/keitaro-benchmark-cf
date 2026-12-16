/**
 * @module shared/conversion-capacity
 * Maps conversion statuses to offer daily/total capacity counter effects.
 */
/** How a conversion status affects offer capacity usage counters. */
export type OfferCapacityEffect = "increase" | "decrease" | "ignore";

/** Effects change used conversions. Decrease removes a prior contribution; it never creates negative usage. */
export function offerCapacityEffect(
  typeId: string,
  types: readonly { id: string; offerCapacity?: OfferCapacityEffect }[] = [],
): OfferCapacityEffect {
  const configured = types.find((item) => item.id === typeId)?.offerCapacity;
  if (configured) return configured;
  if (["sale", "lead", "registration", "deposit", "approved"].includes(typeId)) return "increase";
  if (["rejected", "trash"].includes(typeId)) return "decrease";
  return "ignore";
}
