/**
 * SavedReportsPopover.tsx —— #492 Create Report 报表保存 / 加载 / 删除面板（Mantine 9 Popover）。
 */
import { useState } from "react";
import { ActionIcon, Button, Group, Popover, Stack, Text, TextInput } from "@mantine/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";

import {
  deleteReportPreset,
  fetchSavedReports,
  saveReportPreset,
  type SaveReportPresetInput,
  type SavedReportPreset,
} from "../lib/report";
import { Icon } from "./icons";

export default function SavedReportsPopover({
  currentConfig,
  canSave,
  onApply,
}: {
  currentConfig: Omit<SaveReportPresetInput, "name">;
  canSave: boolean;
  onApply: (preset: SavedReportPreset) => void;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [opened, setOpened] = useState(false);
  const [name, setName] = useState("");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const listQ = useQuery({
    queryKey: ["saved-reports"],
    queryFn: fetchSavedReports,
    enabled: opened,
  });

  const saveM = useMutation({
    mutationFn: (payload: SaveReportPresetInput) => saveReportPreset(payload),
    onSuccess: (reports) => {
      qc.setQueryData(["saved-reports"], reports);
      setName("");
      setErrorMsg(null);
    },
    onError: (err) =>
      setErrorMsg(err instanceof Error ? err.message : t("common.saveFailed", { defaultValue: "保存失败" })),
  });

  const deleteM = useMutation({
    mutationFn: (id: string) => deleteReportPreset(id),
    onSuccess: (reports) => {
      qc.setQueryData(["saved-reports"], reports);
      setErrorMsg(null);
    },
    onError: (err) => setErrorMsg(err instanceof Error ? err.message : "Delete failed"),
  });

  const handleSave = () => {
    const trimmed = name.trim();
    if (!trimmed || !canSave || saveM.isPending) return;
    saveM.mutate({ ...currentConfig, name: trimmed });
  };

  const presets = listQ.data ?? [];

  return (
    <Popover opened={opened} onChange={setOpened} position="bottom-end" width={320} withArrow shadow="md">
      <Popover.Target>
        <button
          type="button"
          className="tc-btn tc-icon-btn"
          data-testid="saved-reports-trigger"
          title={t("report.create.savedReportsOnPanel")}
          aria-label={t("report.create.savedReportsOnPanel")}
          aria-expanded={opened}
          onClick={() => setOpened((v) => !v)}
        >
          <Icon name="columns" width={18} height={18} className="mx-auto" />
        </button>
      </Popover.Target>
      <Popover.Dropdown>
        <Stack gap="xs">
          <Text size="sm" fw={600}>
            {t("report.create.savedReportsOnPanel")}
          </Text>
          <Group gap="xs" wrap="nowrap">
            <TextInput
              size="xs"
              style={{ flex: 1 }}
              value={name}
              onChange={(e) => setName(e.currentTarget.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") handleSave();
              }}
              placeholder={t("common.name", { defaultValue: "Report name" })}
              data-testid="saved-report-name-input"
              maxLength={80}
            />
            <Button
              size="xs"
              onClick={handleSave}
              disabled={!canSave || !name.trim() || saveM.isPending}
              data-testid="saved-report-save-btn"
            >
              {t("common.save", { defaultValue: "Save" })}
            </Button>
          </Group>
          {errorMsg && (
            <Text size="xs" c="red">
              {errorMsg}
            </Text>
          )}
          {listQ.isLoading ? (
            <Text size="xs" c="dimmed">
              ...
            </Text>
          ) : presets.length === 0 ? (
            <Text size="xs" c="dimmed" data-testid="saved-reports-empty">
              {t("common.empty", { defaultValue: "No saved reports" })}
            </Text>
          ) : (
            <Stack gap={4} mah={220} style={{ overflowY: "auto" }}>
              {presets.map((preset) => (
                <Group key={preset.id} justify="space-between" wrap="nowrap" gap="xs">
                  <Button
                    variant="subtle"
                    size="xs"
                    justify="flex-start"
                    style={{ flex: 1, minWidth: 0 }}
                    onClick={() => {
                      onApply(preset);
                      setOpened(false);
                    }}
                    data-testid={`saved-report-apply-${preset.name}`}
                  >
                    <Text size="xs" truncate>
                      {preset.name}
                    </Text>
                  </Button>
                  <ActionIcon
                    size="xs"
                    variant="subtle"
                    color="red"
                    aria-label={`Delete ${preset.name}`}
                    onClick={() => deleteM.mutate(preset.id)}
                    disabled={deleteM.isPending}
                    data-testid={`saved-report-delete-${preset.name}`}
                  >
                    <Icon name="close" width={12} height={12} />
                  </ActionIcon>
                </Group>
              ))}
            </Stack>
          )}
        </Stack>
      </Popover.Dropdown>
    </Popover>
  );
}
