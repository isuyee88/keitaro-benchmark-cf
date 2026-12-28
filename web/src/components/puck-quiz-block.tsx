import type { ComponentConfig } from "@puckeditor/core";
import { Badge, Button, Group, NumberInput, Paper, Progress, Stack, Text, TextInput } from "@mantine/core";
import type { BlockDeviceVisibility } from "../../../shared/landing-modular";
import {
  DEFAULT_QUIZ_CONFIG,
  MAX_QUIZ_OPTIONS,
  normalizeQuizProps,
  type QuizOption,
} from "../../../shared/quiz-schema";
import { addQuizOption, removeQuizOption, updateQuizOptionField } from "../lib/puck-quiz-helpers";
import {
  ANCHOR_ID_FIELD,
  BlockShell,
  DEVICE_VISIBILITY_FIELD,
  defaultsFor,
  ENABLED_FIELD,
  labelFor,
} from "./puck-block-shared";
import { OFFER_BINDING_FIELD } from "./puck-offer-binding";

function normalizeOptionList(value: unknown): QuizOption[] {
  if (!Array.isArray(value)) return DEFAULT_QUIZ_CONFIG.steps[0].options;
  const out: QuizOption[] = [];
  value.forEach((item, idx) => {
    if (typeof item === "string") {
      out.push({ id: `o_${idx + 1}`, label: item, value: `opt_${idx + 1}`, resultKey: "", weight: 1 });
      return;
    }
    if (item && typeof item === "object") {
      const rec = item as Record<string, unknown>;
      out.push({
        id: typeof rec.id === "string" && rec.id ? rec.id : `o_${idx + 1}`,
        label: typeof rec.label === "string" ? rec.label : "",
        value: typeof rec.value === "string" ? rec.value : "",
        resultKey: typeof rec.resultKey === "string" ? rec.resultKey : "",
        weight: typeof rec.weight === "number" && Number.isFinite(rec.weight) ? rec.weight : 1,
      });
    }
  });
  return out.length > 0 ? out : DEFAULT_QUIZ_CONFIG.steps[0].options;
}

function QuizOptionsEditor({ value, onChange }: { value: unknown; onChange: (next: QuizOption[]) => void }) {
  const options = normalizeOptionList(value);
  return (
    <Stack gap="xs">
      {options.map((opt, idx) => (
        <Paper key={opt.id || idx} withBorder p="xs" radius="sm">
          <Stack gap={6}>
            <Group justify="space-between" align="center" gap="xs">
              <Text size="xs" fw={600}>
                选项 {idx + 1}
              </Text>
              <Button
                size="sm"
                variant="subtle"
                color="red"
                disabled={options.length <= 1}
                onClick={() => onChange(removeQuizOption(options, idx))}
              >
                删除
              </Button>
            </Group>
            <TextInput
              size="sm"
              label="选项文案"
              value={opt.label}
              onChange={(e) => onChange(updateQuizOptionField(options, idx, "label", e.currentTarget.value))}
            />
            <Group grow gap="xs">
              <TextInput
                size="sm"
                label="匹配结果 Key"
                placeholder="如 pro / value"
                value={opt.resultKey}
                onChange={(e) => onChange(updateQuizOptionField(options, idx, "resultKey", e.currentTarget.value))}
              />
              <NumberInput
                size="sm"
                label="权重"
                min={0}
                max={10}
                value={opt.weight}
                onChange={(v) => onChange(updateQuizOptionField(options, idx, "weight", typeof v === "number" ? v : 1))}
              />
            </Group>
            <TextInput
              size="sm"
              label="追踪值 (value)"
              placeholder="如 speed"
              value={opt.value}
              onChange={(e) => onChange(updateQuizOptionField(options, idx, "value", e.currentTarget.value))}
            />
          </Stack>
        </Paper>
      ))}
      <Button
        size="sm"
        variant="light"
        disabled={options.length >= MAX_QUIZ_OPTIONS}
        onClick={() => onChange(addQuizOption(options, 0))}
      >
        + 添加选项
      </Button>
    </Stack>
  );
}

function QuizCanvasPreview({ props, accent }: { props: Record<string, unknown>; accent: string }) {
  const cfg = normalizeQuizProps(props);
  const firstStep = cfg.steps[0];
  const progressPct = Math.round(100 / Math.max(1, cfg.steps.length));

  return (
    <BlockShell
      type="quiz"
      enabled={props.enabled as boolean}
      deviceVisibility={props.deviceVisibility as BlockDeviceVisibility}
      accent={accent}
    >
      <Group justify="space-between" align="center" mb={6}>
        <Text fw={700} size="sm">
          {cfg.heading}
        </Text>
        <Group gap={6}>
          <Badge size="xs" variant="light">
            {cfg.steps.length} 步问答
          </Badge>
          <Badge size="xs" variant="outline">
            {cfg.results.length} 套结果
          </Badge>
        </Group>
      </Group>
      {cfg.showProgress && cfg.steps.length > 1 ? (
        <Group gap="xs" align="center" mb={8}>
          <Progress value={progressPct} size="sm" color={accent} style={{ flex: 1 }} />
          <Text size="xs" c="dimmed">
            Step 1 / {cfg.steps.length}
          </Text>
        </Group>
      ) : null}
      <Text size="xs" fw={600}>
        {firstStep.question}
      </Text>
      <Stack gap={4} mt={6}>
        {firstStep.options.map((opt) => (
          <Paper key={opt.id} withBorder px="xs" py={6} radius="sm">
            <Group justify="space-between" gap="xs">
              <Text size="xs">{opt.label}</Text>
              {opt.resultKey ? (
                <Badge size="xs" variant="dot">
                  {opt.resultKey} (+{opt.weight})
                </Badge>
              ) : null}
            </Group>
          </Paper>
        ))}
      </Stack>
      <Group gap={6} mt={8} wrap="wrap">
        {cfg.results.map((res) => (
          <Badge key={res.key} size="xs" variant="light" color="teal">
            → {res.key}: {res.ctaText}
            {res.offerId ? ` (Offer #${res.offerId})` : ""}
          </Badge>
        ))}
      </Group>
    </BlockShell>
  );
}

const QUIZ_FIELDS: ComponentConfig["fields"] = {
  enabled: ENABLED_FIELD,
  deviceVisibility: DEVICE_VISIBILITY_FIELD,
  anchorId: ANCHOR_ID_FIELD,
  offerBinding: OFFER_BINDING_FIELD,
  heading: { type: "text", label: "漏斗标题" },
  showProgress: {
    type: "radio",
    label: "显示进度条",
    options: [
      { label: "显示", value: true },
      { label: "隐藏", value: false },
    ],
  },
  matchingDelayMs: { type: "number", label: "匹配过渡延迟 (ms，0-2000)", min: 0, max: 2000 },
  matchingText: { type: "text", label: "匹配过渡文案" },
  trackParam: { type: "text", label: "答案追踪参数名（如 sub_id_4，留空关闭）" },
  steps: {
    type: "array",
    label: "问答步骤 (Steps)",
    defaultItemProps: {
      id: "step_new",
      question: "New Question",
      subtitle: "",
      options: [
        { id: "o_1", label: "Option A", value: "opt-a", resultKey: "pro", weight: 1 },
        { id: "o_2", label: "Option B", value: "opt-b", resultKey: "value", weight: 1 },
      ],
    },
    getItemSummary: (item: Record<string, unknown>, idx) =>
      typeof item?.question === "string" && item.question ? item.question : `步骤 ${(idx ?? 0) + 1}`,
    arrayFields: {
      question: { type: "text", label: "问题标题" },
      subtitle: { type: "text", label: "问题副标题" },
      options: {
        type: "custom",
        label: "选项列表",
        render: ({ value, onChange }: { value: unknown; onChange: (val: QuizOption[]) => void }) => (
          <QuizOptionsEditor value={value} onChange={onChange} />
        ),
      },
    },
  },
  results: {
    type: "array",
    label: "匹配结果与 Offer (Results)",
    defaultItemProps: {
      key: "match-new",
      badge: "",
      title: "Recommended Match",
      subtitle: "Matched based on your quiz answers.",
      ctaText: "View Match",
      ctaUrl: "{target}",
      offerId: "",
      offerMode: "dynamic",
    },
    getItemSummary: (item: Record<string, unknown>, idx) =>
      typeof item?.title === "string" && item.title
        ? `${String(item.key || `#${(idx ?? 0) + 1}`)} · ${item.title}`
        : `结果 ${(idx ?? 0) + 1}`,
    arrayFields: {
      key: { type: "text", label: "结果标识 Key（供选项指向）" },
      badge: { type: "text", label: "顶部徽章（可选）" },
      title: { type: "text", label: "结果标题" },
      subtitle: { type: "textarea", label: "结果说明" },
      ctaText: { type: "text", label: "CTA 按钮文案" },
      ctaUrl: { type: "text", label: "CTA 链接（默认 {target}）" },
      offerId: { type: "text", label: "绑定 Offer ID（可选数字，动态占位）" },
      offerMode: {
        type: "select",
        label: "Offer 绑定模式",
        options: [
          { label: "动态同步 ({{offer:ID:url}})", value: "dynamic" },
          { label: "静态链接 (ctaUrl)", value: "snapshot" },
        ],
      },
    },
  },
};

export function buildQuizBlock(accent: string): ComponentConfig {
  return {
    label: labelFor("quiz"),
    defaultProps: defaultsFor("quiz"),
    fields: QUIZ_FIELDS,
    render: (props: Record<string, unknown>) => <QuizCanvasPreview props={props} accent={accent} />,
  };
}
