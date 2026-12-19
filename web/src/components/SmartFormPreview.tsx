/**
 * @module web/src/components/SmartFormPreview
 * Interactive Multi-Step Wizard renderer with conditional logic and live calculated fields,
 * mobile-first layout, and --tc-* dark/soft/auto theme tokens (#1686).
 */
import { useMemo, useState } from "react";
import { Badge, Button, Card, Checkbox, Group, NativeSelect, Progress, Stack, Text, TextInput } from "@mantine/core";
import {
  buildSmartFormSubmissionPayload,
  evaluateSmartFormState,
  initialSmartFormValues,
  resolveNextStepId,
  validateSmartFormStep,
  type EvaluatedSmartFormState,
  type SmartFormValues,
} from "../../../shared/smart-form-engine";
import type { SmartFormConfig, SmartFormField, SmartFormStep } from "../../../shared/smart-form-schema";

function SmartFormFieldControl({
  field,
  value,
  formattedCalc,
  error,
  onChange,
}: {
  field: SmartFormField;
  value: string | number | boolean | undefined;
  formattedCalc?: string;
  error?: string;
  onChange: (next: string | number | boolean) => void;
}) {
  if (field.type === "calculated") {
    return (
      <div
        data-testid={"smart-form-calc-" + field.name}
        className="flex items-center justify-between gap-2 rounded-md border border-[var(--tc-border)] bg-[var(--tc-surface-muted2)] px-3 py-2"
      >
        <Text size="xs" fw={500} style={{ color: "var(--tc-text-muted)" }}>
          {field.label}
        </Text>
        <Text size="sm" fw={700} style={{ color: "var(--tc-primary)" }}>
          {formattedCalc ?? "0"}
        </Text>
      </div>
    );
  }
  if (field.type === "select" || field.type === "radio") {
    return (
      <NativeSelect
        size="xs"
        label={field.label}
        required={field.required}
        error={error}
        data={field.options.length ? field.options : ["Option 1"]}
        value={String(value ?? "")}
        onChange={(e) => onChange(e.currentTarget.value)}
      />
    );
  }
  if (field.type === "checkbox") {
    return (
      <Checkbox
        size="xs"
        label={field.label}
        checked={Boolean(value)}
        error={error}
        onChange={(e) => onChange(e.currentTarget.checked)}
      />
    );
  }
  return (
    <TextInput
      size="xs"
      type={field.type === "number" ? "number" : field.type === "email" ? "email" : "text"}
      label={field.label}
      required={field.required}
      placeholder={field.placeholder}
      error={error}
      value={String(value ?? "")}
      onChange={(e) => {
        const raw = e.currentTarget.value;
        onChange(field.type === "number" && raw !== "" ? Number(raw) : raw);
      }}
    />
  );
}

function SmartFormSubmittedCard({
  payload,
  onReset,
}: {
  payload: Record<string, string | number | boolean>;
  onReset: () => void;
}) {
  return (
    <div
      data-testid="smart-form-submitted"
      className="space-y-1.5 rounded-md border border-[var(--tc-border)] bg-[var(--tc-surface-muted2)] p-3 text-xs"
    >
      <Text fw={600} size="xs" style={{ color: "var(--tc-text-strong)" }}>
        Submitted payload preview
      </Text>
      <pre className="whitespace-pre-wrap break-words text-xs text-[var(--tc-text-muted)]">
        {JSON.stringify(payload, null, 2)}
      </pre>
      <Button size="compact-xs" variant="default" onClick={onReset}>
        Reset preview
      </Button>
    </div>
  );
}

function SmartFormStepBody({
  step,
  state,
  values,
  errors,
  canGoBack,
  nextLabel,
  onFieldChange,
  onBack,
  onNext,
}: {
  step: SmartFormStep;
  state: EvaluatedSmartFormState;
  values: SmartFormValues;
  errors: Record<string, string>;
  canGoBack: boolean;
  nextLabel: string;
  onFieldChange: (name: string, next: string | number | boolean) => void;
  onBack: () => void;
  onNext: () => void;
}) {
  return (
    <Stack gap="xs">
      <Text fw={600} size="xs" style={{ color: "var(--tc-text-strong)" }}>
        {step.title}
      </Text>
      {step.fields
        .filter((f) => state.visibleFieldIds.has(f.id))
        .map((field) => (
          <SmartFormFieldControl
            key={field.id}
            field={field}
            value={values[field.name]}
            formattedCalc={state.formattedValues[field.name]}
            error={errors[field.name]}
            onChange={(next) => onFieldChange(field.name, next)}
          />
        ))}
      <Group justify="space-between" mt="xs" wrap="wrap">
        <Button type="button" size="xs" variant="default" disabled={!canGoBack} onClick={onBack}>
          Previous
        </Button>
        <Button type="button" size="xs" onClick={onNext}>
          {nextLabel}
        </Button>
      </Group>
    </Stack>
  );
}

function SmartFormHeader({
  config,
  stepIndex,
  totalSteps,
  accent,
}: {
  config: SmartFormConfig;
  stepIndex: number;
  totalSteps: number;
  accent?: string;
}) {
  return (
    <>
      <Group justify="space-between" align="center" wrap="wrap" gap="xs">
        <div>
          <Text fw={700} size="sm" style={{ color: "var(--tc-text-strong)" }}>
            {config.title}
          </Text>
          {config.subtitle && (
            <Text size="xs" style={{ color: "var(--tc-text-muted)" }}>
              {config.subtitle}
            </Text>
          )}
        </div>
        <Badge size="xs" variant="light">
          Step {stepIndex + 1} / {totalSteps}
        </Badge>
      </Group>
      {config.showProgressBar && (
        <Progress
          value={Math.round(((stepIndex + 1) / totalSteps) * 100)}
          size="sm"
          radius="xl"
          color={accent || "teal"}
          aria-label="Form progress"
        />
      )}
    </>
  );
}

export default function SmartFormPreview({ config, accent }: { config: SmartFormConfig; accent?: string }) {
  const [values, setValues] = useState<SmartFormValues>(() => initialSmartFormValues(config));
  const [stepHistory, setStepHistory] = useState<string[]>([]);
  const [currentStepId, setCurrentStepId] = useState<string>(() => config.steps[0]?.id ?? "");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submittedPayload, setSubmittedPayload] = useState<Record<string, string | number | boolean> | null>(null);

  const state = useMemo(() => evaluateSmartFormState(config, values), [config, values]);
  const activeStepId = state.visibleStepIds.includes(currentStepId)
    ? currentStepId
    : (state.visibleStepIds[0] ?? config.steps[0]?.id ?? "");
  const stepIndex = Math.max(0, state.visibleStepIds.indexOf(activeStepId));
  const totalSteps = Math.max(1, state.visibleStepIds.length);
  const currentStep = config.steps.find((s) => s.id === activeStepId) ?? config.steps[0];
  const nextStepId = resolveNextStepId(config, activeStepId, state);

  const handleNext = () => {
    const stepErrors = validateSmartFormStep(config, activeStepId, state);
    setErrors(stepErrors);
    if (Object.keys(stepErrors).length > 0) return;
    if (nextStepId) {
      setStepHistory((prev) => [...prev, activeStepId]);
      setCurrentStepId(nextStepId);
    } else {
      setSubmittedPayload(buildSmartFormSubmissionPayload(config, values));
    }
  };

  const handleBack = () => {
    setErrors({});
    const prevId = stepHistory[stepHistory.length - 1];
    if (prevId) {
      setStepHistory((prev) => prev.slice(0, -1));
      setCurrentStepId(prevId);
    } else if (stepIndex > 0) {
      setCurrentStepId(state.visibleStepIds[stepIndex - 1]);
    }
  };

  const handleFieldChange = (name: string, next: string | number | boolean) => {
    setValues((prev) => ({ ...prev, [name]: next }));
    setErrors((prev) => {
      if (!prev[name]) return prev;
      const copy = { ...prev };
      delete copy[name];
      return copy;
    });
  };

  return (
    <Card
      withBorder
      radius="md"
      padding="md"
      data-testid="smart-form-wizard"
      style={{ backgroundColor: "var(--tc-surface)", borderColor: "var(--tc-border)", color: "var(--tc-text)" }}
    >
      <Stack gap="xs">
        <SmartFormHeader config={config} stepIndex={stepIndex} totalSteps={totalSteps} accent={accent} />
        {submittedPayload ? (
          <SmartFormSubmittedCard payload={submittedPayload} onReset={() => setSubmittedPayload(null)} />
        ) : (
          currentStep && (
            <SmartFormStepBody
              step={currentStep}
              state={state}
              values={values}
              errors={errors}
              canGoBack={stepIndex > 0 || stepHistory.length > 0}
              nextLabel={nextStepId ? "Next" : config.submitLabel}
              onFieldChange={handleFieldChange}
              onBack={handleBack}
              onNext={handleNext}
            />
          )
        )}
      </Stack>
    </Card>
  );
}
