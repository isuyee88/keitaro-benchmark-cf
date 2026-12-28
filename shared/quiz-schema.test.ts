import { describe, expect, it } from "vitest";
import {
  DEFAULT_QUIZ_CONFIG,
  formatQuizTrackValue,
  normalizeQuizProps,
  quizConfigSchema,
  scoreQuizAnswers,
} from "./quiz-schema";

describe("shared/quiz-schema", () => {
  it("returns 3-step 2-result DEFAULT_QUIZ_CONFIG when props are empty or undefined", () => {
    const cfg = normalizeQuizProps(undefined);
    expect(cfg).toEqual(DEFAULT_QUIZ_CONFIG);
    expect(cfg.steps.length).toBe(3);
    expect(cfg.results.length).toBe(2);
    expect(cfg.showProgress).toBe(true);
    expect(cfg.trackParam).toBe("sub_id_4");
    expect(quizConfigSchema.safeParse(cfg).success).toBe(true);
  });

  it("round-trips a valid multi-step quiz config losslessly", () => {
    const input = {
      heading: "Find Your VPN",
      showProgress: false,
      matchingDelayMs: 600,
      matchingText: "Matching...",
      trackParam: "quiz_ans",
      steps: [
        {
          id: "s1",
          question: "Primary use?",
          subtitle: "Pick one",
          options: [
            { id: "o1", label: "Streaming", value: "stream", resultKey: "pro", weight: 2 },
            { id: "o2", label: "Budget", value: "budget", resultKey: "starter", weight: 1 },
          ],
        },
        {
          id: "s2",
          question: "Devices?",
          subtitle: "",
          options: [
            { id: "o3", label: "5+ devices", value: "many", resultKey: "pro", weight: 1 },
            { id: "o4", label: "1-2 devices", value: "few", resultKey: "starter", weight: 1 },
          ],
        },
      ],
      results: [
        {
          key: "pro",
          badge: "Best Overall",
          title: "Pro Plan",
          subtitle: "Fastest speeds",
          ctaText: "Get Pro",
          ctaUrl: "{target}",
          offerId: "77",
          offerMode: "dynamic" as const,
        },
        {
          key: "starter",
          badge: "Best Value",
          title: "Starter Plan",
          subtitle: "Lowest price",
          ctaText: "Get Starter",
          ctaUrl: "https://partner.example/starter",
          offerId: "",
          offerMode: "dynamic" as const,
        },
      ],
    };

    const normalized = normalizeQuizProps(input);
    expect(normalized).toEqual(input);
    expect(quizConfigSchema.safeParse(normalized).success).toBe(true);
  });

  it("lifts legacy single-question props into a 1-step 1-result funnel", () => {
    const legacy = {
      heading: "Quick Matcher",
      question: "What matters most?",
      options: ["Low Price", "Top Speed"],
      resultTitle: "Top Pick",
      resultSubtitle: "Great choice",
      ctaText: "Claim Deal",
      ctaUrl: "https://offer.example/deal",
      offerBinding: { offerId: "77", mode: "dynamic" },
    };

    const normalized = normalizeQuizProps(legacy);
    expect(normalized.heading).toBe("Quick Matcher");
    expect(normalized.steps).toHaveLength(1);
    expect(normalized.steps[0].question).toBe("What matters most?");
    expect(normalized.steps[0].options.map((o) => o.label)).toEqual(["Low Price", "Top Speed"]);
    expect(normalized.results).toHaveLength(1);
    expect(normalized.results[0]).toMatchObject({
      key: "default",
      title: "Top Pick",
      subtitle: "Great choice",
      ctaText: "Claim Deal",
      ctaUrl: "https://offer.example/deal",
      offerId: "77",
      offerMode: "dynamic",
    });
  });

  it("clamps matchingDelayMs, sanitizes invalid trackParam, and falls back on malformed steps", () => {
    const bad = normalizeQuizProps({
      heading: "Test",
      matchingDelayMs: 9999,
      trackParam: "bad&key=1",
      steps: [{ id: "s1", question: "Empty opts", options: [] }],
      results: [],
    });
    expect(bad.matchingDelayMs).toBe(2000);
    expect(bad.trackParam).toBe("");
    expect(bad.steps.length).toBeGreaterThan(0);
    expect(bad.steps[0].options.length).toBeGreaterThan(0);
    expect(bad.results.length).toBeGreaterThan(0);

    const disabledTrack = normalizeQuizProps({
      ...DEFAULT_QUIZ_CONFIG,
      trackParam: "",
    });
    expect(disabledTrack.trackParam).toBe("");
  });

  it("scores weighted answers, breaks ties by result order, and falls back to first result", () => {
    const cfg = normalizeQuizProps(DEFAULT_QUIZ_CONFIG);
    const [first, second] = cfg.results;

    expect(
      scoreQuizAnswers(cfg, [
        { resultKey: second.key, weight: 2 },
        { resultKey: first.key, weight: 1 },
      ]).key,
    ).toBe(second.key);
    // Tie -> earlier result wins
    expect(
      scoreQuizAnswers(cfg, [
        { resultKey: second.key, weight: 1 },
        { resultKey: first.key, weight: 1 },
      ]).key,
    ).toBe(first.key);
    // Unknown resultKey -> fallback to results[0]
    expect(scoreQuizAnswers(cfg, [{ resultKey: "nonexistent", weight: 5 }]).key).toBe(first.key);
  });

  it("formats compact sanitized quiz tracking value within max length", () => {
    expect(formatQuizTrackValue(["Low Price!", "5+ devices", "  US / EU  "])).toBe("low-price|5-devices|us-eu");
    expect(formatQuizTrackValue(["a".repeat(50), "b".repeat(50)], 32).length).toBeLessThanOrEqual(32);
  });

  it("normalizes option.resultKey symmetrically with result.key and stays idempotent on duplicate keys", () => {
    const firstPass = normalizeQuizProps({
      heading: "Symmetry",
      steps: [
        {
          id: "s1",
          question: "Pick",
          options: [{ id: "o1", label: "Match 3", value: "m3", resultKey: "Match_3", weight: 2 }],
        },
      ],
      results: [
        { key: "dup", title: "First", ctaText: "Go", ctaUrl: "{target}" },
        { key: "dup", title: "Second", ctaText: "Go", ctaUrl: "{target}" },
        { key: "Match_3", title: "Third", ctaText: "Go", ctaUrl: "{target}" },
      ],
    });
    expect(firstPass.steps[0].options[0].resultKey).toBe("match-3");
    expect(firstPass.results[2].key).toBe("match-3");
    expect(scoreQuizAnswers(firstPass, [firstPass.steps[0].options[0]]).key).toBe("match-3");
    // Second pass must be 100% idempotent
    expect(normalizeQuizProps(firstPass)).toEqual(firstPass);
  });
});
