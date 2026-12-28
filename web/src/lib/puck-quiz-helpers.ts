/**
 * @module web/src/lib/puck-quiz-helpers
 * Pure immutable helpers for editing multi-step Quiz steps, options, and results in Puck and Form editors.
 */
import {
  MAX_QUIZ_OPTIONS,
  MAX_QUIZ_RESULTS,
  MAX_QUIZ_STEPS,
  type QuizOption,
  type QuizResult,
  type QuizStep,
} from "../../../shared/quiz-schema";

export function addQuizStep(steps: readonly QuizStep[], defaultResultKey = ""): QuizStep[] {
  if (steps.length >= MAX_QUIZ_STEPS) return [...steps];
  const n = steps.length + 1;
  return [
    ...steps,
    {
      id: `step_${n}`,
      question: `Question ${n}`,
      subtitle: "",
      options: [
        { id: `s${n}_o1`, label: "Option A", value: "opt_a", resultKey: defaultResultKey, weight: 1 },
        { id: `s${n}_o2`, label: "Option B", value: "opt_b", resultKey: defaultResultKey, weight: 1 },
      ],
    },
  ];
}

export function updateQuizStepField<K extends keyof QuizStep>(
  steps: readonly QuizStep[],
  index: number,
  field: K,
  value: QuizStep[K],
): QuizStep[] {
  return steps.map((step, i) => (i === index ? { ...step, [field]: value } : step));
}

export function removeQuizStep(steps: readonly QuizStep[], index: number): QuizStep[] {
  if (steps.length <= 1) return [...steps];
  return steps.filter((_, i) => i !== index);
}

export function addQuizOption(options: readonly QuizOption[], stepIdx: number, defaultResultKey = ""): QuizOption[] {
  if (options.length >= MAX_QUIZ_OPTIONS) return [...options];
  const n = options.length + 1;
  return [
    ...options,
    {
      id: `s${stepIdx + 1}_o${n}`,
      label: `Option ${n}`,
      value: `opt_${n}`,
      resultKey: defaultResultKey,
      weight: 1,
    },
  ];
}

export function updateQuizOptionField<K extends keyof QuizOption>(
  options: readonly QuizOption[],
  index: number,
  field: K,
  value: QuizOption[K],
): QuizOption[] {
  return options.map((opt, i) => (i === index ? { ...opt, [field]: value } : opt));
}

export function removeQuizOption(options: readonly QuizOption[], index: number): QuizOption[] {
  if (options.length <= 1) return [...options];
  return options.filter((_, i) => i !== index);
}

export function addQuizResult(results: readonly QuizResult[]): QuizResult[] {
  if (results.length >= MAX_QUIZ_RESULTS) return [...results];
  const n = results.length + 1;
  return [
    ...results,
    {
      key: `match_${n}`,
      badge: "",
      title: `Recommended Match #${n}`,
      subtitle: "Tailored recommendation based on your answers.",
      ctaText: "View Match",
      ctaUrl: "{target}",
      offerId: "",
      offerMode: "dynamic",
    },
  ];
}

export function updateQuizResultField<K extends keyof QuizResult>(
  results: readonly QuizResult[],
  index: number,
  field: K,
  value: QuizResult[K],
): QuizResult[] {
  return results.map((res, i) => (i === index ? { ...res, [field]: value } : res));
}

export function removeQuizResult(results: readonly QuizResult[], index: number): QuizResult[] {
  if (results.length <= 1) return [...results];
  return results.filter((_, i) => i !== index);
}
