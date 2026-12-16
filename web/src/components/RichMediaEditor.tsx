import { useEffect, useRef, useState, type RefObject } from "react";
import { Button, Group, Paper, Stack, Tabs, Textarea, TextInput } from "@mantine/core";
import { useTranslation } from "react-i18next";
import { sanitizeRichHtml } from "../../../shared/landing-modular";
import { R2MediaPickerModal } from "./R2MediaPickerModal";

export { R2MediaPickerModal };

function RichEditorToolbar({
  linkUrl,
  onChangeLinkUrl,
  onFormat,
  onInsertHtml,
  onOpenMedia,
}: {
  linkUrl: string;
  onChangeLinkUrl: (v: string) => void;
  onFormat: (cmd: string, val?: string) => void;
  onInsertHtml: (snippet: string) => void;
  onOpenMedia: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Group gap="xs" justify="space-between" wrap="wrap">
      <Group gap={6} wrap="wrap">
        <Button type="button" size="xs" variant="default" onClick={() => onFormat("formatBlock", "H2")}>
          H2
        </Button>
        <Button type="button" size="xs" variant="default" onClick={() => onFormat("formatBlock", "H3")}>
          H3
        </Button>
        <Button type="button" size="xs" variant="default" onClick={() => onFormat("bold")}>
          B
        </Button>
        <Button type="button" size="xs" variant="default" onClick={() => onFormat("italic")}>
          I
        </Button>
        <Button type="button" size="xs" variant="default" onClick={() => onFormat("insertUnorderedList")}>
          List
        </Button>
        <Button type="button" size="xs" variant="default" onClick={() => onFormat("removeFormat")}>
          Clear
        </Button>
        <Button
          type="button"
          size="xs"
          variant="default"
          onClick={() => onInsertHtml(`<a href="${linkUrl || "{target}"}" rel="noreferrer noopener">Claim Offer</a>`)}
        >
          {t("landingModular.insertCta", { defaultValue: "+ CTA Link ({target})" })}
        </Button>
        <Button type="button" size="xs" variant="light" onClick={onOpenMedia}>
          {t("landingModular.pickMedia", { defaultValue: "+ R2 Image" })}
        </Button>
      </Group>
      <TextInput
        size="xs"
        aria-label="CTA link target"
        placeholder="{target}"
        value={linkUrl}
        onChange={(e) => onChangeLinkUrl(e.currentTarget.value)}
      />
    </Group>
  );
}

function RichEditorTabs({
  tab,
  onTabChange,
  value,
  onChange,
  visualRef,
  sourceRef,
  onSyncVisual,
}: {
  tab: string | null;
  onTabChange: (v: string | null) => void;
  value: string;
  onChange: (nextHtml: string) => void;
  visualRef: RefObject<HTMLDivElement | null>;
  sourceRef: RefObject<HTMLTextAreaElement | null>;
  onSyncVisual: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Tabs value={tab} onChange={onTabChange}>
      <Tabs.List>
        <Tabs.Tab value="visual">{t("landingModular.tabVisual", { defaultValue: "Visual WYSIWYG" })}</Tabs.Tab>
        <Tabs.Tab value="source">{t("landingModular.tabHtml", { defaultValue: "HTML Source" })}</Tabs.Tab>
        <Tabs.Tab value="preview">{t("landingModular.tabPreview", { defaultValue: "Sanitized Preview" })}</Tabs.Tab>
      </Tabs.List>
      <Tabs.Panel value="visual" pt="xs">
        <Paper withBorder p="sm" radius="sm">
          <div
            ref={visualRef}
            contentEditable
            suppressContentEditableWarning
            onInput={onSyncVisual}
            onBlur={onSyncVisual}
            className="min-h-[140px] outline-none [&_a]:underline [&_h2]:text-lg [&_h2]:font-bold [&_h3]:text-base [&_h3]:font-semibold [&_img]:my-2 [&_img]:max-w-full [&_img]:rounded [&_ul]:list-disc [&_ul]:pl-5"
            data-testid="rich-visual-canvas"
          />
        </Paper>
      </Tabs.Panel>
      <Tabs.Panel value="source" pt="xs">
        <Textarea
          ref={sourceRef}
          minRows={6}
          autosize
          classNames={{ input: "font-mono text-xs" }}
          value={value}
          placeholder="<p>Write editorial story, comparison details, or insert R2 images...</p>"
          onChange={(e) => onChange(e.currentTarget.value)}
        />
      </Tabs.Panel>
      <Tabs.Panel value="preview" pt="xs">
        <Paper withBorder p="sm" radius="sm" className="min-h-[120px]">
          <div
            className="max-w-none [&_a]:underline [&_h2]:text-lg [&_h2]:font-bold [&_h3]:text-base [&_h3]:font-semibold [&_img]:my-2 [&_img]:max-w-full [&_img]:rounded [&_ul]:list-disc [&_ul]:pl-5"
            dangerouslySetInnerHTML={{ __html: sanitizeRichHtml(value) }}
          />
        </Paper>
      </Tabs.Panel>
    </Tabs>
  );
}

function buildSourceSnippet(cmd: string, val?: string): string | null {
  if (cmd === "bold") return "<strong>Bold text</strong>";
  if (cmd === "italic") return "<em>Italic text</em>";
  if (cmd === "formatBlock") return `<${(val ?? "h2").toLowerCase()}>Heading</${(val ?? "h2").toLowerCase()}>`;
  if (cmd === "insertUnorderedList") return "<ul><li>Item 1</li><li>Item 2</li></ul>";
  return null;
}

export default function RichMediaEditor({ value, onChange }: { value: string; onChange: (nextHtml: string) => void }) {
  const [tab, setTab] = useState<string | null>("visual");
  const [mediaOpen, setMediaOpen] = useState(false);
  const [linkUrl, setLinkUrl] = useState("{target}");
  const visualRef = useRef<HTMLDivElement | null>(null);
  const sourceRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    const el = visualRef.current;
    if (el && tab === "visual" && el.innerHTML !== sanitizeRichHtml(value)) {
      el.innerHTML = sanitizeRichHtml(value);
    }
  }, [value, tab]);

  const syncFromVisual = () => {
    if (visualRef.current) onChange(sanitizeRichHtml(visualRef.current.innerHTML));
  };

  const insertAtSourceCursor = (snippet: string) => {
    const ta = sourceRef.current;
    if (!ta) return onChange(value ? `${value}\n${snippet}` : snippet);
    const start = ta.selectionStart ?? value.length;
    const end = ta.selectionEnd ?? value.length;
    onChange(`${value.slice(0, start)}${snippet}${value.slice(end)}`);
  };

  const handleFormat = (cmd: string, val?: string) => {
    if (tab === "visual" && visualRef.current) {
      visualRef.current.focus();
      document.execCommand(cmd, false, val);
      return syncFromVisual();
    }
    const snippet = buildSourceSnippet(cmd, val);
    if (snippet) insertAtSourceCursor(snippet);
  };

  const handleInsertHtml = (snippet: string) => {
    if (tab === "visual" && visualRef.current) {
      visualRef.current.focus();
      document.execCommand("insertHTML", false, snippet);
      return syncFromVisual();
    }
    insertAtSourceCursor(snippet);
  };

  return (
    <Paper withBorder p="sm" radius="sm" data-testid="rich-media-editor">
      <Stack gap="xs">
        <RichEditorToolbar
          linkUrl={linkUrl}
          onChangeLinkUrl={setLinkUrl}
          onFormat={handleFormat}
          onInsertHtml={handleInsertHtml}
          onOpenMedia={() => setMediaOpen(true)}
        />
        <RichEditorTabs
          tab={tab}
          onTabChange={setTab}
          value={value}
          onChange={onChange}
          visualRef={visualRef}
          sourceRef={sourceRef}
          onSyncVisual={syncFromVisual}
        />
      </Stack>
      <R2MediaPickerModal
        opened={mediaOpen}
        onClose={() => setMediaOpen(false)}
        onSelect={(url) => handleInsertHtml(`<figure><img src="${url}" alt="Media" loading="lazy" /></figure>`)}
      />
    </Paper>
  );
}
