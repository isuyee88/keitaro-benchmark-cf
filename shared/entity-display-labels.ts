/**
 * @module shared/entity-display-labels
 * Frozen English display label maps for offer redirects and campaign flow rotations.
 */
/** Display labels do not alter persisted entity enum values. */
export const OFFER_REDIRECT_TYPE_LABELS = Object.freeze({
  "301": "HTTP 301 — Permanent redirect",
  "302": "HTTP 302 — Temporary redirect",
  meta: "HTML meta refresh",
  js: "JavaScript redirect",
  // #348：Keitaro redirects.html「Descriptions」节的三类补充
  remote: "REMOTE — resolve next URL from remote page",
  formsubmit: "FormSubmit — auto-submitting POST form",
  curl: "CURL — show page without redirect",
});

/** Display labels for campaign flow rotation modes. */
export const CAMPAIGN_FLOW_ROTATION_LABELS = Object.freeze({
  weighted: "Weight-based",
  sequential: "Position-based (first match)",
  random: "Random (equal weight)",
});
