/** Display labels do not alter persisted entity enum values. */
export const OFFER_REDIRECT_TYPE_LABELS = Object.freeze({
  "301": "HTTP 301 — Permanent redirect",
  "302": "HTTP 302 — Temporary redirect",
  meta: "HTML meta refresh",
  js: "JavaScript redirect",
});

export const CAMPAIGN_FLOW_ROTATION_LABELS = Object.freeze({
  weighted: "Weight-based",
  sequential: "Position-based (first match)",
  random: "Random (equal weight)",
});
