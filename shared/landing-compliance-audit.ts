/**
 * @module shared/landing-compliance-audit
 * Isomorphic ad-platform compliance & high-conversion landing page auditor.
 * Enforces Google Ads, Microsoft Ads, Meta Ads, Native (Taboola/Outbrain/MGID),
 * Push/Pop, and FTC/GDPR/CCPA guardrails across modular landing templates.
 */
import { parseModularContent, type ModularBlock, type ModularContent, type TrafficChannelId } from "./landing-modular";
import { normalizeSmartFormProps } from "./smart-form-schema";

export type ComplianceSeverity = "blocker" | "warning";

export interface ComplianceFinding {
  code: string;
  severity: ComplianceSeverity;
  message: string;
  blockId?: string;
  suggestion: string;
}

export interface LandingComplianceReport {
  passed: boolean;
  score: number;
  channel: TrafficChannelId;
  blockers: ComplianceFinding[];
  warnings: ComplianceFinding[];
  checksRun: number;
}

const DISCLOSURE_RE =
  /\b(advertiser disclosure|affiliate|commission|sponsored|advertorial|independent|not an official|editorial)\b/i;
const NATIVE_LABEL_RE = /\b(advertorial|sponsored|paid partnership|advertiser disclosure|independent editorial)\b/i;
const FINTECH_TOPIC_RE =
  /\b(fintech|investing|investment|trading|broker|crypto|loan|mortgage|credit card|apr|apy|open account|platform fees)\b/i;
const FINTECH_RISK_RE =
  /\b(not financial|not investment|capital is at risk|informational purposes|fees|risk|does not constitute)\b/i;
const PROHIBITED_CLAIM_PATTERNS: ReadonlyArray<{ label: string; re: RegExp }> = [
  { label: "fake reservation scarcity", re: /\b(your spot is reserved|reservation expires|only \d+ spots? left)\b/i },
  {
    label: "guaranteed profit or zero risk",
    re: /\b(guaranteed profit|risk[- ]free profit|100% guaranteed|zero risk)\b/i,
  },
  { label: "unqualified zero-fee financial promise", re: /\b(start with zero platform fees|completely free money)\b/i },
  {
    label: "deceptive medical or approval claim",
    re: /\b(miracle cure|instant approval guaranteed|doctors hate this)\b/i,
  },
];
const CONSENT_WORDING_RE = /\b(privacy|consent|agree|terms|gdpr|ccpa|policy)\b/i;
const SAFE_ANCHOR_RE = /^[a-zA-Z][a-zA-Z0-9_-]{0,47}$/;
const VALUE_BLOCK_TYPES = new Set([
  "methodology_author",
  "top_list",
  "comparison_table",
  "versus_box",
  "offer_box",
  "rich_media",
  "quiz",
  "smart_form",
  "social_proof",
  "faq_accordion",
]);

function propStr(props: Record<string, unknown>, key: string): string {
  const v = props[key];
  return typeof v === "string" ? v.trim() : "";
}

function collectVisibleStrings(value: unknown, out: string[]): void {
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed) out.push(trimmed);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectVisibleStrings(item, out);
    return;
  }
  if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (k === "ctaUrl" || k === "leftCtaUrl" || k === "rightCtaUrl" || k === "submitActionUrl" || k === "url") {
        continue;
      }
      collectVisibleStrings(v, out);
    }
  }
}

function checkHeaderAndDisclosure(
  blocks: readonly ModularBlock[],
  channel: TrafficChannelId,
  findings: ComplianceFinding[],
): void {
  const trustHeader = blocks.find((b) => b.type === "trust_header");
  const footer = blocks.find((b) => b.type === "compliance_footer");
  if (!trustHeader) {
    findings.push({
      code: "MISSING_TRUST_HEADER",
      severity: "blocker",
      message: "Missing enabled trust_header block with publisher identity and above-the-fold disclosure.",
      suggestion: "Add an enabled trust_header block with brandName, updatedText, and advertiser disclosure.",
    });
    return;
  }
  const brand = propStr(trustHeader.props, "brandName");
  const headerDisc = propStr(trustHeader.props, "disclosureText");
  const headerUpdated = propStr(trustHeader.props, "updatedText");
  const footerDisc = footer ? propStr(footer.props, "disclaimer") : "";
  if (!brand || !headerDisc) {
    findings.push({
      code: "INCOMPLETE_TRUST_HEADER",
      severity: "blocker",
      blockId: trustHeader.id,
      message: "trust_header must include both brandName and disclosureText.",
      suggestion: "Populate brandName and an explicit Advertiser/Editorial Disclosure in trust_header.",
    });
  }
  if (!DISCLOSURE_RE.test(`${headerDisc} ${footerDisc}`)) {
    findings.push({
      code: "MISSING_AFFILIATE_DISCLOSURE",
      severity: "blocker",
      blockId: trustHeader.id,
      message: "Landing page lacks clear affiliate / independent publication disclosure.",
      suggestion: "State clearly that the site is an independent review/advertorial page and may earn commissions.",
    });
  }
  if (channel === "native" && !NATIVE_LABEL_RE.test(`${brand} ${headerUpdated} ${headerDisc}`)) {
    findings.push({
      code: "NATIVE_MISSING_ADVERTORIAL_LABEL",
      severity: "blocker",
      blockId: trustHeader.id,
      message: "Native channel pages must prominently label Advertorial / Sponsored content above the fold.",
      suggestion: "Include 'Advertorial' or 'Sponsored Editorial' in trust_header updatedText or disclosureText.",
    });
  }
}

function collectFooterPolicyIds(props: Record<string, unknown>): Set<string> {
  const raw = Array.isArray(props.policies) ? (props.policies as Array<Record<string, unknown>>) : [];
  return new Set(
    raw.filter((p) => propStr(p, "id") && propStr(p, "title") && propStr(p, "body")).map((p) => propStr(p, "id")),
  );
}

function auditFooterLinks(rawLinks: Array<Record<string, unknown>>, policyIds: Set<string>) {
  const deadAnchors: string[] = [];
  let hasPrivacy = false;
  let hasTerms = false;
  let hasContact = false;
  for (const link of rawLinks) {
    const label = propStr(link, "label");
    const url = propStr(link, "url");
    if (/privacy/i.test(label)) hasPrivacy = true;
    if (/terms/i.test(label)) hasTerms = true;
    if (/contact|about/i.test(label)) hasContact = true;
    if (url.startsWith("#policy-") && !policyIds.has(url.slice(1))) deadAnchors.push(url);
  }
  return { deadAnchors, hasPrivacy, hasTerms, hasContact };
}

function checkComplianceFooter(blocks: readonly ModularBlock[], findings: ComplianceFinding[]): void {
  const footer = blocks.find((b) => b.type === "compliance_footer");
  if (!footer) {
    findings.push({
      code: "MISSING_COMPLIANCE_FOOTER",
      severity: "blocker",
      message: "Missing enabled compliance_footer block (FTC/GDPR/legal disclosures).",
      suggestion: "Add a compliance_footer block with disclaimer, copyright, and working legal policy drawers.",
    });
    return;
  }
  const disclaimer = propStr(footer.props, "disclaimer");
  const copyright = propStr(footer.props, "copyright");
  if (!disclaimer || !copyright) {
    findings.push({
      code: "INCOMPLETE_COMPLIANCE_FOOTER",
      severity: "blocker",
      blockId: footer.id,
      message: "compliance_footer requires non-empty disclaimer and copyright fields.",
      suggestion: "Provide complete FTC/GDPR disclaimer and publisher copyright notice.",
    });
  }

  const policyIds = collectFooterPolicyIds(footer.props);
  const rawLinks = Array.isArray(footer.props.links) ? (footer.props.links as Array<Record<string, unknown>>) : [];
  const { deadAnchors, hasPrivacy, hasTerms, hasContact } = auditFooterLinks(rawLinks, policyIds);

  if (deadAnchors.length > 0) {
    findings.push({
      code: "DEAD_POLICY_ANCHORS",
      severity: "blocker",
      blockId: footer.id,
      message: `compliance_footer contains dead policy anchor link(s): ${deadAnchors.join(", ")}.`,
      suggestion: "Add matching policy drawer entries (id, title, body) in compliance_footer.props.policies.",
    });
  }
  if (!hasPrivacy || !hasTerms || !hasContact) {
    findings.push({
      code: "MISSING_REQUIRED_LEGAL_LINKS",
      severity: "blocker",
      blockId: footer.id,
      message: "compliance_footer must expose Privacy Policy, Terms of Use, and Contact links.",
      suggestion: "Include Privacy, Terms, and Contact entries in compliance_footer.links and policies.",
    });
  }
}

function checkFloatingAndDarkPatterns(
  content: ModularContent,
  blocks: readonly ModularBlock[],
  findings: ComplianceFinding[],
): void {
  const floating = content.floating;
  if (!floating) return;
  if (floating.countdownEnabled) {
    findings.push({
      code: "FAKE_COUNTDOWN_DARK_PATTERN",
      severity: "blocker",
      message: "Evergreen reload-resetting countdown timer is enabled (prohibited dark pattern).",
      suggestion: "Disable floating.countdownEnabled and display verified dates or transparent promo terms instead.",
    });
  }
  if (floating.stickyBarEnabled && floating.showAfterScroll === false) {
    findings.push({
      code: "INTRUSIVE_IMMEDIATE_STICKY_BAR",
      severity: "blocker",
      message: "Sticky bottom bar is shown immediately on initial viewport (showAfterScroll: false).",
      suggestion: "Set floating.showAfterScroll = true to comply with Better Ads Standards on mobile viewports.",
    });
  }
  if (floating.stickyTocEnabled) {
    const validAnchors = blocks.filter(
      (b) => typeof b.anchorId === "string" && SAFE_ANCHOR_RE.test(b.anchorId.trim()) && (b.label || "").trim(),
    );
    if (validAnchors.length < 2) {
      findings.push({
        code: "BROKEN_STICKY_TOC_ANCHORS",
        severity: "warning",
        message: "stickyTocEnabled is true, but fewer than 2 enabled blocks define anchorId and label.",
        suggestion: "Assign explicit anchorId and label to at least 2 key blocks so TOC jump links always match.",
      });
    }
  }
}

function checkEditorialDepthAndVerticalRules(
  content: ModularContent,
  blocks: readonly ModularBlock[],
  channel: TrafficChannelId,
  allText: string,
  findings: ComplianceFinding[],
): void {
  const valueBlocks = blocks.filter((b) => VALUE_BLOCK_TYPES.has(b.type));
  if (valueBlocks.length < 2) {
    findings.push({
      code: "THIN_BRIDGE_PAGE_RISK",
      severity: "blocker",
      message: "Page has fewer than 2 substantive value-add blocks (high Thin Affiliate / Bridge Page risk).",
      suggestion:
        "Add editorial value blocks such as methodology_author, comparison_table, top_list, or faq_accordion.",
    });
  }
  const hasMethodology = blocks.some((b) => b.type === "methodology_author");
  if ((channel === "search" || channel === "cps") && !hasMethodology) {
    findings.push({
      code: "MISSING_EEAT_METHODOLOGY",
      severity: "blocker",
      message: `Channel '${channel}' requires an enabled methodology_author (E-E-A-T) block to avoid thin-affiliate flags.`,
      suggestion: "Add a methodology_author block with reviewer credentials, test date, and scoring rubric.",
    });
  }

  for (const pattern of PROHIBITED_CLAIM_PATTERNS) {
    if (pattern.re.test(allText)) {
      findings.push({
        code: "PROHIBITED_DECEPTIVE_CLAIMS",
        severity: "blocker",
        message: `Detected prohibited ad-policy copy pattern (${pattern.label}).`,
        suggestion: "Replace absolute guarantees or fake urgency with verifiable, transparent product terms.",
      });
    }
  }

  if (content.theme === "dark-fintech" || FINTECH_TOPIC_RE.test(allText)) {
    const footer = blocks.find((b) => b.type === "compliance_footer");
    const disclaimer = footer ? propStr(footer.props, "disclaimer") : "";
    if (!FINTECH_RISK_RE.test(disclaimer)) {
      findings.push({
        code: "FINTECH_MISSING_RISK_DISCLAIMER",
        severity: "blocker",
        blockId: footer?.id,
        message: "Financial/fintech landing page lacks a non-advice & risk disclosure in compliance_footer.",
        suggestion:
          "State clearly in compliance_footer.disclaimer that content is informational, not financial advice, and fees/risks apply.",
      });
    }
  }
}

function checkBlockConversionQuality(block: ModularBlock, findings: ComplianceFinding[]): void {
  if (block.type === "smart_form") {
    const cfg = normalizeSmartFormProps(block.props);
    const allFields = cfg.steps.flatMap((s) => s.fields);
    const collectsPii = allFields.some((f) => f.type === "email" || /email|phone|mobile|name/i.test(f.name));
    const hasConsent = allFields.some((f) => f.type === "checkbox" && CONSENT_WORDING_RE.test(`${f.name} ${f.label}`));
    if (collectsPii && !hasConsent) {
      findings.push({
        code: "SMART_FORM_MISSING_CONSENT",
        severity: "blocker",
        blockId: block.id,
        message: "smart_form collects personal contact info without an explicit privacy consent checkbox.",
        suggestion: "Add a required checkbox field referencing the Privacy Policy and user consent.",
      });
    }
    return;
  }

  if (block.type === "offer_box") {
    const pros = Array.isArray(block.props.pros) ? block.props.pros : [];
    const cons = Array.isArray(block.props.cons) ? block.props.cons : [];
    if (pros.length > 0 && cons.length === 0) {
      findings.push({
        code: "UNBALANCED_PROS_CONS",
        severity: "warning",
        blockId: block.id,
        message: "offer_box lists pros without any transparent cons/trade-offs.",
        suggestion: "Add at least 1 honest limitation or renewal note in cons to boost trust and review compliance.",
      });
    }
    return;
  }

  if (block.type === "top_list") {
    const items = Array.isArray(block.props.items) ? (block.props.items as Array<Record<string, unknown>>) : [];
    const missingCons = items.some((it) => {
      const pros = Array.isArray(it.pros) ? it.pros : [];
      const cons = Array.isArray(it.cons) ? it.cons : [];
      return pros.length > 0 && cons.length === 0;
    });
    if (missingCons) {
      findings.push({
        code: "UNBALANCED_PROS_CONS",
        severity: "warning",
        blockId: block.id,
        message: "One or more top_list items list pros without transparent cons/trade-offs.",
        suggestion: "Include at least 1 honest con (e.g., billing term or renewal rate) per reviewed item.",
      });
    }
  }
}

function checkSmartFormAndConversionQuality(
  content: ModularContent,
  blocks: readonly ModularBlock[],
  findings: ComplianceFinding[],
): void {
  for (const block of blocks) {
    checkBlockConversionQuality(block, findings);
  }

  const hasFaq = blocks.some((b) => b.type === "faq_accordion");
  if (!hasFaq) {
    findings.push({
      code: "MISSING_FAQ_ACCORDION",
      severity: "warning",
      message: "Missing faq_accordion block to address renewal, refund, and affiliate disclosure questions.",
      suggestion: "Add an faq_accordion block with includeSchema: true to improve conversion and review quality.",
    });
  }

  if (content.tracking && content.tracking.trackCtaClicks === false) {
    findings.push({
      code: "MISSING_CTA_TRACKING",
      severity: "warning",
      message: "CTA click tracking is disabled in tracking configuration.",
      suggestion: "Enable tracking.trackCtaClicks = true to measure outbound affiliate conversion performance.",
    });
  }
}

/**
 * Audits a modular landing content payload against ad-platform compliance rules
 * and high-conversion marketing standards.
 */
export function auditModularLandingCompliance(
  rawContent: unknown,
  channel: TrafficChannelId = "cps",
): LandingComplianceReport {
  const parsed = parseModularContent(rawContent);
  if (!parsed) {
    const blocker: ComplianceFinding = {
      code: "INVALID_CONTENT",
      severity: "blocker",
      message: "Modular landing content failed schema validation.",
      suggestion: "Provide a valid ModularContent JSON payload matching modularContentSchema.",
    };
    return { passed: false, score: 0, channel, blockers: [blocker], warnings: [], checksRun: 1 };
  }

  const enabledBlocks = parsed.blocks.filter((b) => b.enabled !== false);
  const findings: ComplianceFinding[] = [];
  const textParts: string[] = [];
  collectVisibleStrings(
    {
      title: parsed.title,
      subtitle: parsed.subtitle,
      blocks: enabledBlocks.map((b) => b.props),
      floating: parsed.floating,
    },
    textParts,
  );
  const allText = textParts.join(" ");

  checkHeaderAndDisclosure(enabledBlocks, channel, findings);
  checkComplianceFooter(enabledBlocks, findings);
  checkFloatingAndDarkPatterns(parsed, enabledBlocks, findings);
  checkEditorialDepthAndVerticalRules(parsed, enabledBlocks, channel, allText, findings);
  checkSmartFormAndConversionQuality(parsed, enabledBlocks, findings);

  const blockers = findings.filter((f) => f.severity === "blocker");
  const warnings = findings.filter((f) => f.severity === "warning");
  const penalty = blockers.length * 25 + warnings.length * 8;
  const score = Math.max(0, 100 - penalty);

  return {
    passed: blockers.length === 0,
    score,
    channel,
    blockers,
    warnings,
    checksRun: 12,
  };
}
