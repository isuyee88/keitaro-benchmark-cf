/**
 * @module shared/quiz-schema
 * Zod schemas (admin/web) + re-exported zero-Zod runtime contracts and normalizer for Quiz blocks.
 */
import { z } from "zod";
import {
  MAX_QUIZ_MATCHING_DELAY_MS,
  MAX_QUIZ_OPTIONS,
  MAX_QUIZ_RESULTS,
  MAX_QUIZ_STEPS,
  SAFE_QUIZ_TRACK_PARAM_RE,
} from "./quiz-runtime";

export {
  DEFAULT_QUIZ_CONFIG,
  MAX_QUIZ_MATCHING_DELAY_MS,
  MAX_QUIZ_OPTIONS,
  MAX_QUIZ_RESULTS,
  MAX_QUIZ_STEPS,
  SAFE_QUIZ_TRACK_PARAM_RE,
  formatQuizTrackValue,
  normalizeQuizProps,
  scoreQuizAnswers,
  type QuizConfig,
  type QuizOption,
  type QuizResult,
  type QuizStep,
} from "./quiz-runtime";

export const quizOptionSchema = z.object({
  id: z.string().trim().min(1).max(64),
  label: z.string().trim().min(1).max(160),
  value: z.string().trim().max(40).default(""),
  resultKey: z.string().trim().max(48).default(""),
  weight: z.number().int().min(0).max(10).default(1),
});

export const quizStepSchema = z.object({
  id: z.string().trim().min(1).max(64),
  question: z.string().trim().min(1).max(240),
  subtitle: z.string().trim().max(240).default(""),
  options: z.array(quizOptionSchema).min(1).max(MAX_QUIZ_OPTIONS),
});

export const quizResultSchema = z.object({
  key: z.string().trim().min(1).max(48),
  badge: z.string().trim().max(80).default(""),
  title: z.string().trim().min(1).max(200),
  subtitle: z.string().trim().max(400).default(""),
  ctaText: z.string().trim().min(1).max(80).default("Continue"),
  ctaUrl: z.string().trim().max(1000).default("{target}"),
  offerId: z
    .string()
    .trim()
    .refine((v) => v === "" || /^\d+$/.test(v), "Offer ID must be numeric")
    .default(""),
  offerMode: z.enum(["dynamic", "snapshot"]).default("dynamic"),
});

export const quizConfigSchema = z.object({
  heading: z.string().trim().min(1).max(160),
  showProgress: z.boolean().default(true),
  matchingDelayMs: z.number().int().min(0).max(MAX_QUIZ_MATCHING_DELAY_MS).default(0),
  matchingText: z.string().trim().max(120).default("Finding your best match..."),
  trackParam: z
    .string()
    .trim()
    .refine((v) => v === "" || SAFE_QUIZ_TRACK_PARAM_RE.test(v), "Invalid query parameter name")
    .default("sub_id_4"),
  steps: z.array(quizStepSchema).min(1).max(MAX_QUIZ_STEPS),
  results: z.array(quizResultSchema).min(1).max(MAX_QUIZ_RESULTS),
});
