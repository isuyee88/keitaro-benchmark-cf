// web/src/lib/outbound-macros.ts —— Web facade over the shared outbound macro catalog.
// Split the canonical catalog into base params and Sub ID params for grouped UI rendering.
import {
  OUTBOUND_MACRO_KEYS,
  OUTBOUND_SUBID_FIRST_KEY,
  buildOutboundMacroQuery,
  renderOutboundTrackingLink,
  validateOutboundMacros,
} from "../../../shared/outbound-macros";

export { OUTBOUND_MACRO_KEYS, renderOutboundTrackingLink, validateOutboundMacros };

export const OUTBOUND_CHANNELS = {
  generic: {},
  propellerads: { external_id: "{clickid}", sub_id_1: "{subid}" },
  facebook: { external_id: "{{ad.id}}", sub_id_1: "{{site_source_name}}" },
  google: { external_id: "{gclid}", sub_id_1: "{campaignid}" },
} as const;
export type OutboundChannel = keyof typeof OUTBOUND_CHANNELS;

export function outboundChannelMapping(channel: OutboundChannel): Record<string, string> {
  return { ...OUTBOUND_CHANNELS[channel] };
}

export function outboundChannelMacros(channel: OutboundChannel): string[] {
  return Object.keys(OUTBOUND_CHANNELS[channel]);
}

export function renderOutboundChannelTrackingLink(
  baseUrl: string,
  channel: OutboundChannel,
  macros: readonly string[],
): string {
  const validated = validateOutboundMacros(macros);
  if (!validated.ok) throw new Error(`invalid outbound macros: ${validated.reason}`);
  const fragmentIndex = baseUrl.indexOf("#");
  const withoutFragment = fragmentIndex < 0 ? baseUrl : baseUrl.slice(0, fragmentIndex);
  const fragment = fragmentIndex < 0 ? "" : baseUrl.slice(fragmentIndex);
  const existingKeys = new Set(new URL(withoutFragment).searchParams.keys());
  const params = Object.entries(OUTBOUND_CHANNELS[channel])
    .filter(([key]) => !existingKeys.has(key))
    .map(([key, value]) => `${key}=${value}`);
  const macroQuery = buildMacroQuery(
    validated.macros,
    new Set([...existingKeys, ...Object.keys(OUTBOUND_CHANNELS[channel])]),
  );
  if (macroQuery) params.push(macroQuery);
  const rendered = params.length
    ? `${withoutFragment}${withoutFragment.includes("?") ? "&" : "?"}${params.join("&")}`
    : withoutFragment;
  return rendered + fragment;
}

function buildMacroQuery(macros: readonly string[], reserved: ReadonlySet<string>): string {
  const accepted = macros.filter((key) => !reserved.has(key));
  if (!accepted.length) return "";
  return buildOutboundMacroQuery(accepted);
}

/** Group macros into base params and the Sub ID 1..30 block for the builder UI. */
export function outboundMacroGroups(): { base: string[]; subIds: string[] } {
  const splitAt = OUTBOUND_MACRO_KEYS.indexOf(OUTBOUND_SUBID_FIRST_KEY);
  const firstSubId = splitAt === -1 ? OUTBOUND_MACRO_KEYS.length : splitAt;
  return {
    base: OUTBOUND_MACRO_KEYS.slice(0, firstSubId),
    subIds: OUTBOUND_MACRO_KEYS.slice(firstSubId),
  };
}
