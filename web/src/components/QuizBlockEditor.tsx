import { Button, Group, NumberInput, Paper, Stack, Switch, Text, Textarea, TextInput } from "@mantine/core";
import {
  MAX_QUIZ_OPTIONS,
  MAX_QUIZ_RESULTS,
  MAX_QUIZ_STEPS,
  normalizeQuizProps,
  type QuizConfig,
  type QuizOption,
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
} from "../lib/puck-quiz-helpers";

function readDraftQuizConfig(props: Record<string, unknown>): QuizConfig {
  const base = normalizeQuizProps(props);
  return {
    ...base,
    heading: typeof props.heading === "string" ? props.heading : base.heading,
    trackParam: typeof props.trackParam === "string" ? props.trackParam : base.trackParam,
    steps: Array.isArray(props.steps) && props.steps.length > 0 ? (props.steps as QuizStep[]) : base.steps,
    results: Array.isArray(props.results) && props.results.length > 0 ? (props.results as QuizResult[]) : base.results,
  };
}

function QuizOptionRow({
  opt,
  optIdx,
  canRemove,
  onPatch,
  onRemove,
}: {
  opt: QuizOption;
  optIdx: number;
  canRemove: boolean;
  onPatch: <K extends keyof QuizOption>(field: K, value: QuizOption[K]) => void;
  onRemove: () => void;
}) {
  return (
    <div className="grid gap-2 sm:grid-cols-4">
      <TextInput
        size="sm"
        label={`Option ${optIdx + 1}`}
        value={opt.label}
        onChange={(e) => onPatch("label", e.currentTarget.value)}
      />
      <TextInput
        size="sm"
        label="Result Key"
        placeholder="pro"
        value={opt.resultKey}
        onChange={(e) => onPatch("resultKey", e.currentTarget.value)}
      />
      <NumberInput
        size="sm"
        label="Weight"
        min={0}
        max={10}
        value={opt.weight}
        onChange={(v) => onPatch("weight", typeof v === "number" ? v : 1)}
      />
      <Group align="flex-end" gap="xs">
        <TextInput
          size="sm"
          label="Track Value"
          style={{ flex: 1 }}
          value={opt.value}
          onChange={(e) => onPatch("value", e.currentTarget.value)}
        />
        <Button
          size="sm"
          variant="subtle"
          color="red"
          aria-label="Remove option"
          disabled={!canRemove}
          onClick={onRemove}
        >
          ×
        </Button>
      </Group>
    </div>
  );
}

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
  const options = Array.isArray(step.options) ? step.options : [];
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
        {options.map((opt, optIdx) => (
          <QuizOptionRow
            key={optIdx}
            opt={opt}
            optIdx={optIdx}
            canRemove={options.length > 1}
            onPatch={(field, value) =>
              onChangeStep({ ...step, options: updateQuizOptionField(options, optIdx, field, value) })
            }
            onRemove={() => onChangeStep({ ...step, options: removeQuizOption(options, optIdx) })}
          />
        ))}
        <Button
          size="sm"
          variant="light"
          disabled={options.length >= MAX_QUIZ_OPTIONS}
          onClick={() => onChangeStep({ ...step, options: addQuizOption(options, index, defaultResultKey) })}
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
            Result {index + 1} ({result.key || "unnamed"})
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

function QuizSettingsRow({ cfg, onPatch }: { cfg: QuizConfig; onPatch: (next: Partial<QuizConfig>) => void }) {
  return (
    <Stack gap="xs">
      <TextInput
        size="sm"
        label="Quiz Heading"
        value={cfg.heading}
        onChange={(e) => onPatch({ heading: e.currentTarget.value })}
      />
      <div className="grid gap-2 sm:grid-cols-3">
        <Switch
          size="sm"
          label="Show Progress Bar"
          checked={cfg.showProgress}
          onChange={(e) => onPatch({ showProgress: e.currentTarget.checked })}
        />
        <NumberInput
          size="sm"
          label="Matching Delay (ms)"
          min={0}
          max={2000}
          value={cfg.matchingDelayMs}
          onChange={(v) => onPatch({ matchingDelayMs: typeof v === "number" ? v : 0 })}
        />
        <TextInput
          size="sm"
          label="Answer Track Param"
          placeholder="sub_id_4"
          value={cfg.trackParam}
          onChange={(e) => onPatch({ trackParam: e.currentTarget.value })}
        />
      </div>
    </Stack>
  );
}

export function QuizBlockEditor({
  props,
  onChange,
}: {
  props: Record<string, unknown>;
  onChange: (p: Record<string, unknown>) => void;
}) {
  const cfg = readDraftQuizConfig(props);
  const patch = (next: Partial<QuizConfig>) => onChange({ ...props, ...cfg, ...next });
  const defaultKey = cfg.results[0]?.key ?? "";

  return (
    <Stack gap="sm">
      <QuizSettingsRow cfg={cfg} onPatch={patch} />
      <Stack gap="xs">
        <Text size="xs" fw={700}>
          Questions ({cfg.steps.length})
        </Text>
        {cfg.steps.map((step, i) => (
          <QuizStepCard
            key={i}
            step={step}
            index={i}
            canRemove={cfg.steps.length > 1}
            defaultResultKey={defaultKey}
            onChangeStep={(nextStep) => patch({ steps: cfg.steps.map((s, idx) => (idx === i ? nextStep : s)) })}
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
            key={i}
            result={res}
            index={i}
            canRemove={cfg.results.length > 1}
            onChangeResult={(nextRes) => patch({ results: cfg.results.map((r, idx) => (idx === i ? nextRes : r)) })}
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
