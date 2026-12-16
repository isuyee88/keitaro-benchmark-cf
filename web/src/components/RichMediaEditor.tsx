import { useEffect, useRef, useState } from "react";
import { Button, Group, Modal, Paper, SimpleGrid, Stack, Tabs, Text, Textarea, TextInput } from "@mantine/core";
import { useTranslation } from "react-i18next";
import { sanitizeRichHtml } from "../../../shared/landing-modular";
import { getToken } from "../lib/auth";

interface MediaItem {
  key: string;
  url: string;
  size: number;
  uploadedAt: string;
  contentType: string;
}

async function fetchR2MediaList(): Promise<MediaItem[]> {
  const token = getToken();
  const res = await fetch("/api/admin/landings/media", {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  const json = (await res.json()) as { ok?: boolean; items?: MediaItem[]; error?: string };
  if (!res.ok || !json.ok) throw new Error(json.error || "Failed to load media");
  return json.items ?? [];
}

async function uploadR2MediaFile(file: File): Promise<MediaItem> {
  const fd = new FormData();
  fd.append("file", file);
  const token = getToken();
  const res = await fetch("/api/admin/landings/media", {
    method: "POST",
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    body: fd,
  });
  const json = (await res.json()) as { ok?: boolean; media?: MediaItem; error?: string };
  if (!res.ok || !json.ok || !json.media) throw new Error(json.error || "Upload failed");
  return json.media;
}

function MediaLibraryGrid({
  items,
  loading,
  onSelect,
  onClose,
}: {
  items: MediaItem[];
  loading: boolean;
  onSelect: (url: string) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  if (items.length === 0 && !loading) {
    return (
      <Text size="xs" c="dimmed">
        {t("landingModular.mediaEmpty", { defaultValue: "No images uploaded yet." })}
      </Text>
    );
  }
  return (
    <SimpleGrid cols={{ base: 2, sm: 3 }} spacing="sm">
      {items.map((item) => (
        <Paper key={item.key} withBorder p="xs" radius="sm">
          <Stack gap="xs">
            <img src={item.url} alt={item.key} className="h-24 w-full rounded object-cover" loading="lazy" />
            <Text size="xs" truncate="end">
              {item.key.split("/").pop()}
            </Text>
            <Button
              type="button"
              size="sm"
              variant="light"
              onClick={() => {
                onSelect(item.url);
                onClose();
              }}
            >
              {t("common.insert", { defaultValue: "Insert" })}
            </Button>
          </Stack>
        </Paper>
      ))}
    </SimpleGrid>
  );
}

function R2MediaModalActions({
  uploading,
  loading,
  onUploadFile,
  onRefresh,
}: {
  uploading: boolean;
  loading: boolean;
  onUploadFile: (file: File | null) => void;
  onRefresh: () => void;
}) {
  const { t } = useTranslation();
  const fileRef = useRef<HTMLInputElement | null>(null);
  return (
    <Group justify="space-between">
      <input
        ref={fileRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif,image/avif"
        className="hidden"
        onChange={(e) => onUploadFile(e.currentTarget.files?.[0] ?? null)}
      />
      <Button
        type="button"
        size="sm"
        loading={uploading}
        onClick={() => fileRef.current?.click()}
        data-testid="r2-media-upload-btn"
      >
        {t("landingModular.uploadImage", { defaultValue: "Upload Image to R2" })}
      </Button>
      <Button type="button" size="sm" variant="default" loading={loading} onClick={onRefresh}>
        {t("common.refresh", { defaultValue: "Refresh" })}
      </Button>
    </Group>
  );
}

export function R2MediaPickerModal({
  opened,
  onClose,
  onSelect,
}: {
  opened: boolean;
  onClose: () => void;
  onSelect: (url: string) => void;
}) {
  const { t } = useTranslation();
  const [items, setItems] = useState<MediaItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refreshMedia = async () => {
    setLoading(true);
    setError(null);
    try {
      setItems(await fetchR2MediaList());
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!opened) return;
    let active = true;
    fetchR2MediaList()
      .then((list) => {
        if (active) setItems(list);
      })
      .catch((e) => {
        if (active) setError((e as Error).message);
      });
    return () => {
      active = false;
    };
  }, [opened]);

  const handleUpload = async (file: File | null) => {
    if (!file) return;
    setUploading(true);
    setError(null);
    try {
      const media = await uploadR2MediaFile(file);
      await refreshMedia();
      onSelect(media.url);
      onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setUploading(false);
    }
  };

  return (
    <Modal
      opened={opened}
      onClose={onClose}
      title={t("landingModular.mediaLibrary", { defaultValue: "R2 Media Library" })}
      size="lg"
    >
      <Stack gap="sm">
        <R2MediaModalActions
          uploading={uploading}
          loading={loading}
          onUploadFile={(file) => void handleUpload(file)}
          onRefresh={() => void refreshMedia()}
        />
        {error && (
          <Text size="xs" c="red" role="alert">
            {error}
          </Text>
        )}
        <MediaLibraryGrid items={items} loading={loading} onSelect={onSelect} onClose={onClose} />
      </Stack>
    </Modal>
  );
}

function RichEditorToolbar({
  linkUrl,
  onChangeLinkUrl,
  onInsert,
  onOpenMedia,
}: {
  linkUrl: string;
  onChangeLinkUrl: (val: string) => void;
  onInsert: (snippet: string) => void;
  onOpenMedia: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Group justify="space-between" wrap="wrap" gap="xs">
      <Group gap="xs" wrap="wrap">
        <Button type="button" size="sm" variant="default" onClick={() => onInsert("<h2>Section Heading</h2>")}>
          H2
        </Button>
        <Button type="button" size="sm" variant="default" onClick={() => onInsert("<p><strong>Bold text</strong></p>")}>
          B
        </Button>
        <Button
          type="button"
          size="sm"
          variant="default"
          onClick={() => onInsert("<ul><li>Benefit 1</li><li>Benefit 2</li></ul>")}
        >
          List
        </Button>
        <Button
          type="button"
          size="sm"
          variant="default"
          onClick={() => onInsert(`<a href="${linkUrl || "{target}"}" rel="noreferrer noopener">Claim Offer</a>`)}
        >
          {t("landingModular.insertCta", { defaultValue: "+ CTA Link ({target})" })}
        </Button>
        <Button type="button" size="sm" variant="light" onClick={onOpenMedia}>
          {t("landingModular.pickMedia", { defaultValue: "+ R2 Image" })}
        </Button>
      </Group>
      <TextInput
        size="sm"
        aria-label="CTA link target"
        placeholder="{target}"
        value={linkUrl}
        onChange={(e) => onChangeLinkUrl(e.currentTarget.value)}
      />
    </Group>
  );
}

export default function RichMediaEditor({ value, onChange }: { value: string; onChange: (nextHtml: string) => void }) {
  const { t } = useTranslation();
  const [tab, setTab] = useState<string | null>("source");
  const [mediaOpen, setMediaOpen] = useState(false);
  const [linkUrl, setLinkUrl] = useState("{target}");

  const insertSnippet = (snippet: string) => {
    onChange(value ? `${value}\n${snippet}` : snippet);
  };

  return (
    <Paper withBorder p="sm" radius="sm" data-testid="rich-media-editor">
      <Stack gap="xs">
        <RichEditorToolbar
          linkUrl={linkUrl}
          onChangeLinkUrl={setLinkUrl}
          onInsert={insertSnippet}
          onOpenMedia={() => setMediaOpen(true)}
        />
        <Tabs value={tab} onChange={setTab}>
          <Tabs.List>
            <Tabs.Tab value="source">{t("landingModular.tabHtml", { defaultValue: "HTML Source" })}</Tabs.Tab>
            <Tabs.Tab value="preview">{t("landingModular.tabPreview", { defaultValue: "Sanitized Preview" })}</Tabs.Tab>
          </Tabs.List>
          <Tabs.Panel value="source" pt="xs">
            <Textarea
              minRows={6}
              autosize
              classNames={{ input: "font-mono text-xs" }}
              value={value}
              placeholder="<p>Write editorial story, comparison details, or insert R2 images...</p>"
              onChange={(e) => onChange(e.currentTarget.value)}
            />
          </Tabs.Panel>
          <Tabs.Panel value="preview" pt="xs">
            <Paper withBorder p="sm" radius="sm" className="min-h-[120px] bg-[var(--tc-bg)]">
              <div
                className="prose prose-sm max-w-none"
                dangerouslySetInnerHTML={{ __html: sanitizeRichHtml(value) }}
              />
            </Paper>
          </Tabs.Panel>
        </Tabs>
      </Stack>
      <R2MediaPickerModal
        opened={mediaOpen}
        onClose={() => setMediaOpen(false)}
        onSelect={(url) => insertSnippet(`<figure><img src="${url}" alt="Media" loading="lazy" /></figure>`)}
      />
    </Paper>
  );
}
