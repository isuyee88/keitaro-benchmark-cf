import { useEffect, useRef, useState } from "react";
import { ActionIcon, Button, Group, Modal, Paper, SimpleGrid, Stack, Text } from "@mantine/core";
import { useTranslation } from "react-i18next";
import { getToken } from "../lib/auth";

export interface MediaItem {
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

async function deleteR2MediaFile(key: string): Promise<void> {
  const token = getToken();
  const res = await fetch(`/api/admin/landings/media/${key}`, {
    method: "DELETE",
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  const json = (await res.json()) as { ok?: boolean; error?: string };
  if (!res.ok || !json.ok) throw new Error(json.error || "Delete failed");
}

function MediaLibraryGrid({
  items,
  loading,
  deletingKey,
  onSelect,
  onDelete,
  onClose,
}: {
  items: MediaItem[];
  loading: boolean;
  deletingKey: string | null;
  onSelect: (url: string) => void;
  onDelete: (key: string) => void;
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
            <Group justify="space-between" gap={4} wrap="nowrap">
              <Text size="xs" truncate="end" className="flex-1">
                {item.key.split("/").pop()}
              </Text>
              <Text size="xs" c="dimmed">
                {Math.max(1, Math.round(item.size / 1024))}KB
              </Text>
            </Group>
            <Group gap="xs">
              <Button
                type="button"
                size="xs"
                variant="light"
                className="flex-1"
                onClick={() => {
                  onSelect(item.url);
                  onClose();
                }}
              >
                {t("common.insert", { defaultValue: "Insert" })}
              </Button>
              <ActionIcon
                type="button"
                size="sm"
                variant="subtle"
                color="red"
                loading={deletingKey === item.key}
                aria-label="Delete image"
                onClick={() => onDelete(item.key)}
              >
                ×
              </ActionIcon>
            </Group>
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

function useR2MediaLibrary(opened: boolean) {
  const [items, setItems] = useState<MediaItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [deletingKey, setDeletingKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      setItems(await fetchR2MediaList());
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load media");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!opened) return;
    let active = true;
    void Promise.resolve().then(async () => {
      if (!active) return;
      setLoading(true);
      setError(null);
      try {
        const list = await fetchR2MediaList();
        if (active) setItems(list);
      } catch (e) {
        if (active) setError(e instanceof Error ? e.message : "Failed to load media");
      } finally {
        if (active) setLoading(false);
      }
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
      setItems((prev) => [media, ...prev]);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Upload failed");
    } finally {
      setUploading(false);
    }
  };

  const handleDelete = async (key: string) => {
    setDeletingKey(key);
    setError(null);
    try {
      await deleteR2MediaFile(key);
      setItems((prev) => prev.filter((item) => item.key !== key));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Delete failed");
    } finally {
      setDeletingKey(null);
    }
  };

  return { items, loading, uploading, deletingKey, error, load, handleUpload, handleDelete };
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
  const { items, loading, uploading, deletingKey, error, load, handleUpload, handleDelete } =
    useR2MediaLibrary(opened);

  return (
    <Modal
      opened={opened}
      onClose={onClose}
      title={t("landingModular.mediaLibrary", { defaultValue: "R2 Media Library" })}
      size="lg"
    >
      <Stack gap="sm">
        <R2MediaModalActions uploading={uploading} loading={loading} onUploadFile={handleUpload} onRefresh={load} />
        {error ? (
          <Text size="xs" c="red">
            {error}
          </Text>
        ) : null}
        <MediaLibraryGrid
          items={items}
          loading={loading}
          deletingKey={deletingKey}
          onSelect={onSelect}
          onDelete={handleDelete}
          onClose={onClose}
        />
      </Stack>
    </Modal>
  );
}
