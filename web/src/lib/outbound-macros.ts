// web/src/lib/outbound-macros.ts —— Web facade over the shared outbound macro catalog.
// Split the canonical catalog into base params and Sub ID params for grouped UI rendering.
import {
  OUTBOUND_MACRO_KEYS,
  OUTBOUND_SUBID_FIRST_KEY,
  renderOutboundTrackingLink,
  validateOutboundMacros,
} from "../../../shared/outbound-macros";

export { OUTBOUND_MACRO_KEYS, renderOutboundTrackingLink, validateOutboundMacros };

/** Group macros into base params and the Sub ID 1..30 block for the builder UI. */
export function outboundMacroGroups(): { base: string[]; subIds: string[] } {
  const splitAt = OUTBOUND_MACRO_KEYS.indexOf(OUTBOUND_SUBID_FIRST_KEY);
  const firstSubId = splitAt === -1 ? OUTBOUND_MACRO_KEYS.length : splitAt;
  return {
    base: OUTBOUND_MACRO_KEYS.slice(0, firstSubId),
    subIds: OUTBOUND_MACRO_KEYS.slice(firstSubId),
  };
}
