import type { OfferMetadata } from "../../shared/offer-metadata-runtime";
import { parseLandingRoutingRules } from "../../shared/landing-routing-runtime";
import { listLandingsReferencingOffer } from "./campaign-offer-pool";
import { invalidateKvKey } from "../infra/cache";
import { offerConfigKey, readOfferPublicationRow, buildOfferConfig, type OfferConfig } from "./offer-config";

const OFFER_PLACEHOLDER_RE = /\{\{offer:([a-zA-Z0-9_-]+):([a-zA-Z0-9_:-]+)\}\}/g;

export function compiledLandingKey(landingId: string): string {
  return `landing:compiled:${landingId}:v1`;
}

export function escapeHtmlText(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function sanitizeSafeUrl(raw: string | undefined): string {
  if (!raw) return "";
  const trimmed = raw.trim();
  if (/^https?:\/\//i.test(trimmed) || trimmed.startsWith("/")) {
    return escapeHtmlText(trimmed);
  }
  return "";
}

function renderSpecsHtml(meta: OfferMetadata | undefined): string {
  if (!meta?.specs?.length) return "";
  const rows = meta.specs
    .map((s) => `<tr><th>${escapeHtmlText(s.key)}</th><td>${escapeHtmlText(s.value)}</td></tr>`)
    .join("");
  return `<table class="tc-offer-specs"><tbody>${rows}</tbody></table>`;
}

const SIMPLE_FIELD_GETTERS: Record<string, (offer: OfferConfig) => string> = {
  title: (o) => escapeHtmlText(o.offerMetadata?.productTitle || o.offerName || ""),
  price: (o) => escapeHtmlText(o.offerMetadata?.price ?? ""),
  oldPrice: (o) => escapeHtmlText(o.offerMetadata?.oldPrice ?? ""),
  couponCode: (o) => escapeHtmlText(o.offerMetadata?.couponCode ?? ""),
  rating: (o) => (o.offerMetadata?.rating !== undefined ? escapeHtmlText(String(o.offerMetadata.rating)) : ""),
  imageUrl: (o) => sanitizeSafeUrl(o.offerMetadata?.imageUrl),
  url: (o) => sanitizeSafeUrl(o.url),
  specsHtml: (o) => renderSpecsHtml(o.offerMetadata),
};

function resolveOfferField(offer: OfferConfig | undefined, field: string): string {
  if (!offer) return "";
  const getter = SIMPLE_FIELD_GETTERS[field];
  if (getter) return getter(offer);
  if (field.startsWith("spec:")) {
    const key = field.slice(5).toLowerCase();
    const hit = offer.offerMetadata?.specs.find((s) => s.key.toLowerCase() === key);
    return hit ? escapeHtmlText(hit.value) : "";
  }
  return "";
}

export function extractOfferIdsFromHtml(html: string | null | undefined): string[] {
  if (!html) return [];
  const ids = new Set<string>();
  for (const match of html.matchAll(OFFER_PLACEHOLDER_RE)) {
    if (match[1]) ids.add(match[1]);
  }
  return [...ids];
}

export function extractLandingReferencedOfferIds(
  html: string | null | undefined,
  routingRulesRaw: string | null | undefined,
): string[] {
  const ids = new Set<string>(extractOfferIdsFromHtml(html));
  for (const rule of parseLandingRoutingRules(routingRulesRaw)) {
    for (const v of rule.variants) {
      for (const id of extractOfferIdsFromHtml(v.html)) ids.add(id);
      if (v.offer_id && v.offer_id !== "__none__") ids.add(v.offer_id);
    }
  }
  return [...ids];
}

export function inlineOfferPlaceholders(html: string, offersById: ReadonlyMap<string, OfferConfig>): string {
  if (!html || !html.includes("{{offer:")) return html;
  return html.replace(OFFER_PLACEHOLDER_RE, (_full, offerId: string, field: string) => {
    return resolveOfferField(offersById.get(offerId), field);
  });
}

export async function loadOfferConfigsByIds(
  kv: KVNamespace | undefined,
  db: D1Database | undefined,
  offerIds: string[],
): Promise<Map<string, OfferConfig>> {
  const result = new Map<string, OfferConfig>();
  const unique = [...new Set(offerIds.filter(Boolean))];
  if (unique.length === 0) return result;

  await Promise.all(
    unique.map(async (id) => {
      if (kv) {
        const cached = (await kv.get(offerConfigKey(id), "json").catch(() => null)) as OfferConfig | null;
        if (cached && cached.offerId) {
          result.set(id, cached);
          return;
        }
      }
      if (db) {
        const row = await readOfferPublicationRow(db, id).catch(() => null);
        if (row && !row.archived_at) {
          const built = buildOfferConfig(row);
          if (built) {
            result.set(id, built);
            if (kv) await kv.put(offerConfigKey(id), JSON.stringify(built)).catch(() => undefined);
          }
        }
      }
    }),
  );
  return result;
}

export async function invalidateCompiledLandingsForOffer(
  kv: KVNamespace | undefined,
  db: D1Database | undefined,
  offerId: string,
): Promise<void> {
  if (!kv || !db) return;
  const landingIds = await listLandingsReferencingOffer(db, offerId).catch(() => []);
  await Promise.all(landingIds.map((lid) => invalidateKvKey(kv, compiledLandingKey(lid)).catch(() => undefined)));
}
