/**
 * @module shared/ab-significance
 * Single source of truth for A/B split-testing statistical significance, Bayesian
 * Probability-to-Beat-Baseline (P2BB%), and minimum sample size guards.
 *
 * Designed for affiliate media buying (Offer & Landing A/B tests):
 * - Prevents premature traffic reallocation on small-sample noise (<100 clicks or <5 conversions).
 * - Uses Beta(alpha = 1 + conversions, beta = 1 + nonConversions) posterior with fast
 *   deterministic normal approximation for P(B > A) — zero runtime overhead, 100% deterministic.
 */

export type AbVerdict = "insufficient_sample" | "winner" | "loser" | "inconclusive";

export interface AbVariantInput {
  id: string;
  clicks: number;
  conversions: number;
  revenue?: number;
}

export interface AbSignificanceOptions {
  /** Minimum clicks per variant before declaring a statistical verdict (default: 100). */
  minClicks?: number;
  /** Minimum conversions across the compared pair before declaring winner/loser (default: 5). */
  minConversions?: number;
  /** P2BB threshold to declare a clear winner (default: 0.95). */
  winThreshold?: number;
}

export interface AbVariantEvaluation {
  id: string;
  clicks: number;
  conversions: number;
  conversionRate: number;
  epc: number;
  /** Probability [0, 1] that this variant beats the best other variant (or baseline). */
  winProbability: number;
  /** True when the variant meets the minimum click floor. */
  sampleSufficient: boolean;
  verdict: AbVerdict;
}

const DEFAULT_MIN_CLICKS = 100;
const DEFAULT_MIN_CONVERSIONS = 5;
const DEFAULT_WIN_THRESHOLD = 0.95;

/** Abramowitz & Stegun 7.1.26 erf approximation (max error < 1.5e-7). */
function erf(x: number): number {
  const sign = x < 0 ? -1 : 1;
  const ax = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * ax);
  const poly = ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t;
  return sign * (1 - poly * Math.exp(-ax * ax));
}

function normalCdf(z: number): number {
  return 0.5 * (1 + erf(z / Math.SQRT2));
}

/**
 * Computes P(Rate_A > Rate_B) under Beta(1 + conv, 1 + clicks - conv) posteriors
 * using the analytical mean/variance normal approximation.
 */
export function betaWinProbability(clicksA: number, convA: number, clicksB: number, convB: number): number {
  const nA = Math.max(0, clicksA);
  const kA = Math.max(0, Math.min(nA, convA));
  const nB = Math.max(0, clicksB);
  const kB = Math.max(0, Math.min(nB, convB));

  const a1 = kA + 1;
  const b1 = nA - kA + 1;
  const a2 = kB + 1;
  const b2 = nB - kB + 1;

  const mean1 = a1 / (a1 + b1);
  const mean2 = a2 / (a2 + b2);
  const var1 = (a1 * b1) / ((a1 + b1) ** 2 * (a1 + b1 + 1));
  const var2 = (a2 * b2) / ((a2 + b2) ** 2 * (a2 + b2 + 1));
  const denom = Math.sqrt(var1 + var2);
  if (denom <= 0) return 0.5;
  return Math.max(0, Math.min(1, normalCdf((mean1 - mean2) / denom)));
}

function pickComparisonOpponent(variant: AbVariantInput, all: readonly AbVariantInput[]): AbVariantInput | null {
  let bestOther: AbVariantInput | null = null;
  let bestRate = -1;
  for (const candidate of all) {
    if (candidate.id === variant.id) continue;
    const rate = candidate.clicks > 0 ? candidate.conversions / candidate.clicks : 0;
    if (rate > bestRate || (rate === bestRate && candidate.clicks > (bestOther?.clicks ?? -1))) {
      bestRate = rate;
      bestOther = candidate;
    }
  }
  return bestOther;
}

function classifyVerdict(params: {
  sampleSufficient: boolean;
  opponentSufficient: boolean;
  pairConversions: number;
  minConversions: number;
  winProbability: number;
  winThreshold: number;
}): AbVerdict {
  if (!params.sampleSufficient || !params.opponentSufficient || params.pairConversions < params.minConversions) {
    return "insufficient_sample";
  }
  if (params.winProbability >= params.winThreshold) return "winner";
  if (params.winProbability <= 1 - params.winThreshold) return "loser";
  return "inconclusive";
}

/**
 * Evaluates a pool of A/B test variants (Offers or Landings) and returns per-variant
 * conversion rate, EPC, Bayesian win probability (P2BB), and sample-size guarded verdict.
 */
export function evaluateAbVariants(
  variants: readonly AbVariantInput[],
  options: AbSignificanceOptions = {},
): AbVariantEvaluation[] {
  const minClicks = Math.max(1, options.minClicks ?? DEFAULT_MIN_CLICKS);
  const minConversions = Math.max(1, options.minConversions ?? DEFAULT_MIN_CONVERSIONS);
  const winThreshold = options.winThreshold ?? DEFAULT_WIN_THRESHOLD;

  return variants.map((v) => {
    const clicks = Math.max(0, v.clicks);
    const conversions = Math.max(0, Math.min(clicks, v.conversions));
    const revenue = typeof v.revenue === "number" && Number.isFinite(v.revenue) ? v.revenue : 0;
    const conversionRate = clicks > 0 ? conversions / clicks : 0;
    const epc = clicks > 0 ? revenue / clicks : 0;
    const sampleSufficient = clicks >= minClicks;

    const opponent = pickComparisonOpponent(v, variants);
    if (!opponent) {
      return {
        id: v.id,
        clicks,
        conversions,
        conversionRate,
        epc,
        winProbability: 0.5,
        sampleSufficient,
        verdict: sampleSufficient ? "inconclusive" : "insufficient_sample",
      };
    }

    const winProbability = betaWinProbability(clicks, conversions, opponent.clicks, opponent.conversions);
    const verdict = classifyVerdict({
      sampleSufficient,
      opponentSufficient: opponent.clicks >= minClicks,
      pairConversions: conversions + Math.max(0, opponent.conversions),
      minConversions,
      winProbability,
      winThreshold,
    });

    return {
      id: v.id,
      clicks,
      conversions,
      conversionRate,
      epc,
      winProbability,
      sampleSufficient,
      verdict,
    };
  });
}
