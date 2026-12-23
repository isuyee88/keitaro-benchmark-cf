/**
 * @module web/src/components/BlockAffiliateEditors
 * Mantine property editors for methodology_author and faq_accordion modular blocks.
 */
import { Button, Group, Paper, Stack, Switch, Text, Textarea, TextInput } from "@mantine/core";

function strVal(props: Record<string, unknown>, key: string, fallback = ""): string {
  return typeof props[key] === "string" ? (props[key] as string) : fallback;
}

export function MethodologyAuthorEditor({
  props,
  onChange,
}: {
  props: Record<string, unknown>;
  onChange: (p: Record<string, unknown>) => void;
}) {
  return (
    <Stack gap="xs">
      <div className="grid gap-2 sm:grid-cols-2">
        <TextInput
          size="sm"
          label="Section Heading"
          value={strVal(props, "heading")}
          onChange={(e) => onChange({ ...props, heading: e.currentTarget.value })}
        />
        <TextInput
          size="sm"
          label="Author / Reviewer Name"
          value={strVal(props, "authorName")}
          onChange={(e) => onChange({ ...props, authorName: e.currentTarget.value })}
        />
      </div>
      <TextInput
        size="sm"
        label="Last Verified Date & Cadence"
        value={strVal(props, "reviewedDate")}
        onChange={(e) => onChange({ ...props, reviewedDate: e.currentTarget.value })}
      />
      <Textarea
        size="sm"
        minRows={2}
        autosize
        label="Author Credentials"
        value={strVal(props, "authorCredentials")}
        onChange={(e) => onChange({ ...props, authorCredentials: e.currentTarget.value })}
      />
      <Textarea
        size="sm"
        minRows={2}
        autosize
        label="Editorial Independence Note"
        value={strVal(props, "independenceNote")}
        onChange={(e) => onChange({ ...props, independenceNote: e.currentTarget.value })}
      />
    </Stack>
  );
}

export function FaqAccordionEditor({
  props,
  onChange,
}: {
  props: Record<string, unknown>;
  onChange: (p: Record<string, unknown>) => void;
}) {
  const items = Array.isArray(props.items) ? (props.items as Array<{ question?: string; answer?: string }>) : [];
  const updateItem = (idx: number, patch: { question?: string; answer?: string }) => {
    const next = items.map((it, i) => (i === idx ? { ...it, ...patch } : it));
    onChange({ ...props, items: next });
  };

  return (
    <Stack gap="xs">
      <Group justify="space-between" wrap="wrap" gap="xs">
        <TextInput
          size="sm"
          className="flex-1"
          label="FAQ Heading"
          value={strVal(props, "heading", "Frequently Asked Questions")}
          onChange={(e) => onChange({ ...props, heading: e.currentTarget.value })}
        />
        <Switch
          size="xs"
          mt={20}
          label="Include FAQPage JSON-LD"
          checked={props.includeSchema !== false}
          onChange={(e) => onChange({ ...props, includeSchema: e.currentTarget.checked })}
        />
      </Group>
      {items.map((item, idx) => (
        <Paper key={idx} withBorder p="xs" radius="xs">
          <Stack gap={6}>
            <Group justify="space-between">
              <Text size="xs" fw={600}>
                Q&A #{idx + 1}
              </Text>
              <Button
                type="button"
                size="compact-xs"
                variant="subtle"
                color="red"
                onClick={() => onChange({ ...props, items: items.filter((_, i) => i !== idx) })}
              >
                Remove
              </Button>
            </Group>
            <TextInput
              size="xs"
              placeholder="Question"
              value={item.question ?? ""}
              onChange={(e) => updateItem(idx, { question: e.currentTarget.value })}
            />
            <Textarea
              size="xs"
              minRows={2}
              autosize
              placeholder="Answer"
              value={item.answer ?? ""}
              onChange={(e) => updateItem(idx, { answer: e.currentTarget.value })}
            />
          </Stack>
        </Paper>
      ))}
      <Button
        type="button"
        size="xs"
        variant="light"
        onClick={() => onChange({ ...props, items: [...items, { question: "", answer: "" }] })}
      >
        + Add FAQ Item
      </Button>
    </Stack>
  );
}
