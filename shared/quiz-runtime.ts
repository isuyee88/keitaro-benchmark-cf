/**
 * @module shared/quiz-runtime
 * Zero-Zod runtime contracts, defaults, legacy-compatible normalizer, and deterministic scorer
 * for the multi-step modular Quiz funnel block.
 */

export interface QuizOption {
  id: string;
  label: string;
  value: string;
  resultKey: string;
  weight: number;
}

export interface QuizStep {
  id: string;
  question: string;
  subtitle: string;
  options: QuizOption[];
}

export interface QuizResult {
  key: string;
  badge: string;
  title: string;
  subtitle: string;
  ctaText: string;
  ctaUrl: string;
  offerId: string;
  offerMode: "dynamic" | "snapshot";
}

export interface QuizConfig {
  heading: string;
  showProgress: boolean;
  matchingDelayMs: number;
  matchingText: string;
  trackParam: string;
  steps: QuizStep[];
  results: QuizResult[];
}

export const SAFE_QUIZ_TRACK_PARAM_RE = /^[a-zA-Z0-9_.-]{1,32}$/;
export const MAX_QUIZ_STEPS = 8;
export const MAX_QUIZ_OPTIONS = 8;
export const MAX_QUIZ_RESULTS = 8;
export const MAX_QUIZ_MATCHING_DELAY_MS = 2000;

export const DEFAULT_QUIZ_CONFIG: QuizConfig = {
  heading: "Find Your Best Match in 30 Seconds",
  showProgress: true,
  matchingDelayMs: 0,
  matchingText: "Finding your best match...",
  trackParam: "sub_id_4",
  steps: [
    {
      id: "step_1",
      question: "What is your #1 priority right now?",
      subtitle: "Select the factor that matters most to you.",
      options: [
        { id: "s1_o1", label: "Fastest Performance & Reliability", value: "speed", resultKey: "pro", weight: 2 },
        { id: "s1_o2", label: "Lowest Introductory Price", value: "budget", resultKey: "value", weight: 2 },
        { id: "s1_o3", label: "Best Beginner Setup", value: "beginner", resultKey: "value", weight: 1 },
      ],
    },
    {
      id: "step_2",
      question: "How many devices or seats do you need?",
      subtitle: "",
      options: [
        { id: "s2_o1", label: "1–3 personal devices", value: "personal", resultKey: "value", weight: 1 },
        { id: "s2_o2", label: "5+ devices or team use", value: "team", resultKey: "pro", weight: 2 },
      ],
    },
    {
      id: "step_3",
      question: "Which billing option fits your budget best?",
      subtitle: "",
      options: [
        { id: "s3_o1", label: "2-year promo lock-in (biggest savings)", value: "2yr", resultKey: "pro", weight: 1 },
        { id: "s3_o2", label: "Flexible annual starter plan", value: "1yr", resultKey: "value", weight: 1 },
      ],
    },
  ],
  results: [
    {
      key: "pro",
      badge: "BEST OVERALL MATCH",
      title: "Recommended Match: #1 Pro Pick",
      subtitle: "Built for top speed, multi-device coverage, and verified 30-day refund terms.",
      ctaText: "View Pro Match",
      ctaUrl: "{target}",
      offerId: "",
      offerMode: "dynamic",
    },
    {
      key: "value",
      badge: "BEST VALUE MATCH",
      title: "Recommended Match: Value Starter Pick",
      subtitle: "Lowest introductory pricing with beginner-friendly onboarding and transparent renewal rates.",
      ctaText: "View Value Match",
      ctaUrl: "{target}",
      offerId: "",
      offerMode: "dynamic",
    },
  ],
};

function asText(value: unknown, fallback = "", maxLen = 300): string {
  if (typeof value !== "string") return fallback;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, maxLen) : fallback;
}

function asWeight(value: unknown): number {
  const num = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(num) || num < 0) return 1;
  return Math.min(10, Math.round(num));
}

function clampDelay(value: unknown): number {
  const num = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(num) || num <= 0) return 0;
  return Math.min(MAX_QUIZ_MATCHING_DELAY_MS, Math.round(num));
}

function slugToken(raw: string, fallback: string): string {
  const cleaned = raw
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 24);
  return cleaned || fallback;
}

function normalizeTrackParam(value: unknown): string {
  if (value === undefined) return DEFAULT_QUIZ_CONFIG.trackParam;
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  if (!trimmed) return "";
  return SAFE_QUIZ_TRACK_PARAM_RE.test(trimmed) ? trimmed : "";
}

function normalizeOption(raw: unknown, stepIdx: number, optIdx: number): QuizOption | null {
  if (typeof raw === "string") {
    const label = raw.trim().slice(0, 160);
    if (!label) return null;
    return {
      id: `s${stepIdx + 1}_o${optIdx + 1}`,
      label,
      value: slugToken(label, `opt${optIdx + 1}`),
      resultKey: "",
      weight: 1,
    };
  }
  if (!raw || typeof raw !== "object") return null;
  const rec = raw as Record<string, unknown>;
  const label = asText(rec.label, "", 160);
  if (!label) return null;
  return {
    id: asText(rec.id, `s${stepIdx + 1}_o${optIdx + 1}`, 64),
    label,
    value: asText(rec.value, slugToken(label, `opt${optIdx + 1}`), 40),
    resultKey: slugToken(asText(rec.resultKey, "", 48), ""),
    weight: asWeight(rec.weight),
  };
}

function normalizeSteps(raw: unknown): QuizStep[] {
  if (!Array.isArray(raw)) return [];
  const out: QuizStep[] = [];
  for (let i = 0; i < raw.length && out.length < MAX_QUIZ_STEPS; i++) {
    const item = raw[i];
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const question = asText(rec.question, "", 240);
    const rawOpts = Array.isArray(rec.options) ? rec.options : [];
    const options: QuizOption[] = [];
    for (let j = 0; j < rawOpts.length && options.length < MAX_QUIZ_OPTIONS; j++) {
      const opt = normalizeOption(rawOpts[j], i, j);
      if (opt) options.push(opt);
    }
    if (!question || options.length === 0) continue;
    out.push({
      id: asText(rec.id, `step_${out.length + 1}`, 64),
      question,
      subtitle: asText(rec.subtitle, "", 240),
      options,
    });
  }
  return out;
}

function normalizeResults(raw: unknown): QuizResult[] {
  if (!Array.isArray(raw)) return [];
  const out: QuizResult[] = [];
  const seenKeys = new Set<string>();
  for (let i = 0; i < raw.length && out.length < MAX_QUIZ_RESULTS; i++) {
    const item = raw[i];
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const title = asText(rec.title, "", 200);
    if (!title) continue;
    let key = slugToken(asText(rec.key, `result-${i + 1}`, 48), `result-${i + 1}`);
    if (seenKeys.has(key)) key = `${key}-${i + 1}`;
    seenKeys.add(key);
    const rawOfferId = rec.offerId != null ? String(rec.offerId).trim() : "";
    out.push({
      key,
      badge: asText(rec.badge, "", 80),
      title,
      subtitle: asText(rec.subtitle, "", 400),
      ctaText: asText(rec.ctaText, "Continue", 80),
      ctaUrl: asText(rec.ctaUrl, "{target}", 1000),
      offerId: /^\d+$/.test(rawOfferId) ? rawOfferId : "",
      offerMode: rec.offerMode === "snapshot" ? "snapshot" : "dynamic",
    });
  }
  return out;
}

function hasLegacyFlatFields(props: Record<string, unknown>): boolean {
  return (
    (typeof props.question === "string" && props.question.trim().length > 0) ||
    (Array.isArray(props.options) && props.options.length > 0) ||
    (typeof props.resultTitle === "string" && props.resultTitle.trim().length > 0)
  );
}

function liftLegacyQuizProps(props: Record<string, unknown>): QuizConfig {
  const rawOptions = Array.isArray(props.options) ? props.options : DEFAULT_QUIZ_CONFIG.steps[0].options;
  const options = rawOptions.map((o, idx) => normalizeOption(o, 0, idx)).filter((o): o is QuizOption => o !== null);
  const binding = props.offerBinding as { offerId?: string | number; mode?: string } | undefined;
  const rawOfferId = binding?.offerId != null ? String(binding.offerId).trim() : "";

  return {
    heading: asText(props.heading, DEFAULT_QUIZ_CONFIG.heading, 160),
    showProgress: typeof props.showProgress === "boolean" ? props.showProgress : false,
    matchingDelayMs: clampDelay(props.matchingDelayMs),
    matchingText: asText(props.matchingText, DEFAULT_QUIZ_CONFIG.matchingText, 120),
    trackParam: normalizeTrackParam(props.trackParam),
    steps: [
      {
        id: "step_1",
        question: asText(props.question, DEFAULT_QUIZ_CONFIG.steps[0].question, 240),
        subtitle: "",
        options: options.length > 0 ? options : DEFAULT_QUIZ_CONFIG.steps[0].options,
      },
    ],
    results: [
      {
        key: "default",
        badge: "",
        title: asText(props.resultTitle, DEFAULT_QUIZ_CONFIG.results[0].title, 200),
        subtitle: asText(props.resultSubtitle, DEFAULT_QUIZ_CONFIG.results[0].subtitle, 400),
        ctaText: asText(props.ctaText, "Continue", 80),
        ctaUrl: asText(props.ctaUrl, "{target}", 1000),
        offerId: /^\d+$/.test(rawOfferId) ? rawOfferId : "",
        offerMode: binding?.mode === "snapshot" ? "snapshot" : "dynamic",
      },
    ],
  };
}

/** Normalizes multi-step or legacy single-question Quiz block props into a valid QuizConfig. */
export function normalizeQuizProps(props: Record<string, unknown> | QuizConfig | null | undefined): QuizConfig {
  if (!props || Object.keys(props).length === 0) return DEFAULT_QUIZ_CONFIG;
  const rec = props as Record<string, unknown>;
  const steps = normalizeSteps(rec.steps);
  if (steps.length === 0 && !Array.isArray(rec.steps) && hasLegacyFlatFields(rec)) {
    return liftLegacyQuizProps(rec);
  }
  const results = normalizeResults(rec.results);
  return {
    heading: asText(rec.heading, DEFAULT_QUIZ_CONFIG.heading, 160),
    showProgress: typeof rec.showProgress === "boolean" ? rec.showProgress : true,
    matchingDelayMs: clampDelay(rec.matchingDelayMs),
    matchingText: asText(rec.matchingText, DEFAULT_QUIZ_CONFIG.matchingText, 120),
    trackParam: normalizeTrackParam(rec.trackParam),
    steps: steps.length > 0 ? steps : DEFAULT_QUIZ_CONFIG.steps,
    results: results.length > 0 ? results : DEFAULT_QUIZ_CONFIG.results,
  };
}

/** Deterministic weighted scorer; ties broken by configured result order, falls back to results[0]. */
export function scoreQuizAnswers(
  config: QuizConfig,
  selections: ReadonlyArray<{ resultKey?: string; weight?: number }>,
): QuizResult {
  const scores = new Map<string, number>();
  for (const r of config.results) scores.set(r.key, 0);
  for (const sel of selections) {
    const key = (sel.resultKey ?? "").trim();
    if (!key || !scores.has(key)) continue;
    const weight = typeof sel.weight === "number" && Number.isFinite(sel.weight) && sel.weight >= 0 ? sel.weight : 1;
    scores.set(key, (scores.get(key) ?? 0) + weight);
  }
  let best = config.results[0] ?? DEFAULT_QUIZ_CONFIG.results[0];
  let bestScore = scores.get(best.key) ?? 0;
  for (const r of config.results) {
    const score = scores.get(r.key) ?? 0;
    if (score > bestScore) {
      best = r;
      bestScore = score;
    }
  }
  return best;
}

/** Formats selected option values into a compact, URL-safe pipe-delimited tracking string. */
export function formatQuizTrackValue(values: readonly string[], maxLen = 64): string {
  const tokens = values.map((v) => slugToken(v, "")).filter(Boolean);
  return tokens.join("|").slice(0, Math.max(1, maxLen));
}
