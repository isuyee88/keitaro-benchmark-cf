import { Button, Group, NumberInput, Paper, Stack, Switch, Text, Textarea, TextInput } from "@mantine/core";
import {
  MAX_QUIZ_OPTIONS,
  MAX_QUIZ_RESULTS,
  MAX_QUIZ_STEPS,
  normalizeQuizProps,
  type QuizConfig,
  type QuizResult,
  type QuizStep,
} from "../../../shared/quiz-schema";
import {
  addQuizOption,
  addQuizResult,
  addQuizStep,
  removeQuizOption,
  removeQuizResult,
  removeQuizStep,
  updateQuizOptionField,
  updateQuizResultField,
  updateQuizStepField,
} from "../lib/puck-quiz-helpers";

function QuizStepCard({
  step,
  index,
  canRemove,
  defaultResultKey,
  onChangeStep,
  onRemoveStep,
}: {
  step: QuizStep;
  index: number;
  canRemove: boolean;
  defaultResultKey: string;
  onChangeStep: (next: QuizStep) => void;
  onRemoveStep: () => void;
}) {
  return (
    <Paper withBorder p="xs" radius="sm">
      <Stack gap="xs">
        <Group justify="space-between" align="center">
          <Text size="xs" fw={700}>
            Step {index + 1}
          </Text>
          <Button size="sm" variant="subtle" color="red" disabled={!canRemove} onClick={onRemoveStep}>
            Remove Step
          </Button>
        </Group>
        <TextInput
          size="sm"
          label="Question"
          value={step.question}
          onChange={(e) => onChangeStep({ ...step, question: e.currentTarget.value })}
        />
        <TextInput
          size="sm"
          label="Subtitle (optional)"
          value={step.subtitle}
          onChange={(e) => onChangeStep({ ...step, subtitle: e.currentTarget.value })}
        />
        {step.options.map((opt, optIdx) => (
          <div key={opt.id || optIdx} className="grid gap-2 sm:grid-cols-4">
            <TextInput
              size="sm"
              label={`Option ${optIdx + 1}`}
              value={opt.label}
              onChange={(e) =>
                onChangeStep({
                  ...step,
                  options: updateQuizOptionField(step.options, optIdx, "label", e.currentTarget.value),
                })
              }
            />
            <TextInput
              size="sm"
              label="Result Key"
              placeholder="pro"
              value={opt.resultKey}
              onChange={(e) =>
                onChangeStep({
                  ...step,
                  options: updateQuizOptionField(step.options, optIdx, "resultKey", e.currentTarget.value),
                })
              }
            />
            <NumberInput
              size="sm"
              label="Weight"
              min={0}
              max={10}
              value={opt.weight}
              onChange={(v) =>
                onChangeStep({
                  ...step,
                  options: updateQuizOptionField(step.options, optIdx, "weight", typeof v === "number" ? v : 1),
                })
              }
            />
            <Group align="flex-end" gap="xs">
              <TextInput
                size="sm"
                label="Track Value"
                style={{ flex: 1 }}
                value={opt.value}
                onChange={(e) =>
                  onChangeStep({
                    ...step,
                    options: updateQuizOptionField(step.options, optIdx, "value", e.currentTarget.value),
                  })
                }
              />
              <Button
                size="sm"
                variant="subtle"
                color="red"
                disabled={step.options.length <= 1}
                onClick={() => onChangeStep({ ...step, options: removeQuizOption(step.options, optIdx) })}
              >
                ×
              </Button>
            </Group>
          </div>
        ))}
        <Button
          size="sm"
          variant="light"
          disabled={step.options.length >= MAX_QUIZ_OPTIONS}
          onClick={() => onChangeStep({ ...step, options: addQuizOption(step.options, index, defaultResultKey) })}
        >
          + Add Option
        </Button>
      </Stack>
    </Paper>
  );
}

function QuizResultCard({
  result,
  index,
  canRemove,
  onChangeResult,
  onRemoveResult,
}: {
  result: QuizResult;
  index: number;
  canRemove: boolean;
  onChangeResult: (next: QuizResult) => void;
  onRemoveResult: () => void;
}) {
  return (
    <Paper withBorder p="xs" radius="sm">
      <Stack gap="xs">
        <Group justify="space-between" align="center">
          <Text size="xs" fw={700}>
            Result {index + 1} ({result.key})
          </Text>
          <Button size="sm" variant="subtle" color="red" disabled={!canRemove} onClick={onRemoveResult}>
            Remove Result
          </Button>
        </Group>
        <div className="grid gap-2 sm:grid-cols-2">
          <TextInput
            size="sm"
            label="Result Key"
            value={result.key}
            onChange={(e) => onChangeResult({ ...result, key: e.currentTarget.value })}
          />
          <TextInput
            size="sm"
            label="Badge (optional)"
            value={result.badge}
            onChange={(e) => onChangeResult({ ...result, badge: e.currentTarget.value })}
          />
        </div>
        <TextInput
          size="sm"
          label="Result Title"
          value={result.title}
          onChange={(e) => onChangeResult({ ...result, title: e.currentTarget.value })}
        />
        <Textarea
          size="sm"
          minRows={2}
          autosize
          label="Result Subtitle"
          value={result.subtitle}
          onChange={(e) => onChangeResult({ ...result, subtitle: e.currentTarget.value })}
        />
        <div className="grid gap-2 sm:grid-cols-3">
          <TextInput
            size="sm"
            label="CTA Text"
            value={result.ctaText}
            onChange={(e) => onChangeResult({ ...result, ctaText: e.currentTarget.value })}
          />
          <TextInput
            size="sm"
            label="CTA URL"
            value={result.ctaUrl}
            onChange={(e) => onChangeResult({ ...result, ctaUrl: e.currentTarget.value })}
          />
          <TextInput
            size="sm"
            label="Offer ID (optional)"
            placeholder="e.g. 77"
            value={result.offerId}
            onChange={(e) => onChangeResult({ ...result, offerId: e.currentTarget.value })}
          />
        </div>
      </Stack>
    </Paper>
  );
}

export function QuizBlockEditor({
  props,
  onChange,
}: {
  props: Record<string, unknown>;
  onChange: (p: Record<string, unknown>) => void;
}) {
  const cfg = normalizeQuizProps(props);
  const patch = (next: Partial<QuizConfig>) => onChange({ ...props, ...cfg, ...next });
  const defaultKey = cfg.results[0]?.key ?? "";

  return (
    <Stack gap="sm">
      <TextInput
        size="sm"
        label="Quiz Heading"
        value={cfg.heading}
        onChange={(e) => patch({ heading: e.currentTarget.value })}
      />
      <div className="grid gap-2 sm:grid-cols-3">
        <Switch
          size="sm"
          label="Show Progress Bar"
          checked={cfg.showProgress}
          onChange={(e) => patch({ showProgress: e.currentTarget.checked })}
        />
        <NumberInput
          size="sm"
          label="Matching Delay (ms)"
          min={0}
          max={2000}
          value={cfg.matchingDelayMs}
          onChange={(v) => patch({ matchingDelayMs: typeof v === "number" ? v : 0 })}
        />
        <TextInput
          size="sm"
          label="Answer Track Param"
          placeholder="sub_id_4"
          value={cfg.trackParam}
          onChange={(e) => patch({ trackParam: e.currentTarget.value })}
        />
      </div>
      <Stack gap="xs">
        <Text size="xs" fw={700}>
          Questions ({cfg.steps.length})
        </Text>
        {cfg.steps.map((step, i) => (
          <QuizStepCard
            key={step.id || i}
            step={step}
            index={i}
            canRemove={cfg.steps.length > 1}
            defaultResultKey={defaultKey}
            onChangeStep={(nextStep) => patch({ steps: updateQuizStepField(cfg.steps, i, "question", nextStep.question).map((s, idx) => (idx === i ? nextStep : s)) })}
            onRemoveStep={() => patch({ steps: removeQuizStep(cfg.steps, i) })}
          />
        ))}
        <Button
          size="sm"
          variant="light"
          disabled={cfg.steps.length >= MAX_QUIZ_STEPS}
          onClick={() => patch({ steps: addQuizStep(cfg.steps, defaultKey) })}
        >
          + Add Question Step
        </Button>
      </Stack>
      <Stack gap="xs">
        <Text size="xs" fw={700}>
          Matched Results & Offers ({cfg.results.length})
        </Text>
        {cfg.results.map((res, i) => (
          <QuizResultCard
            key={res.key || i}
            result={res}
            index={i}
            canRemove={cfg.results.length > 1}
            onChangeResult={(nextRes) =>
              patch({ results: updateQuizResultField(cfg.results, i, "title", nextRes.title).map((r, idx) => (idx === i ? nextRes : r)) })
            }
            onRemoveResult={() => patch({ results: removeQuizResult(cfg.results, i) })}
          />
        ))}
        <Button
          size="sm"
          variant="light"
          disabled={cfg.results.length >= MAX_QUIZ_RESULTS}
          onClick={() => patch({ results: addQuizResult(cfg.results) })}
        >
          + Add Matched Result
        </Button>
      </Stack>
    </Stack>
  );
}
