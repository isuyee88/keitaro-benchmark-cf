/**
 * @module web/src/components/SavedReportsPopover
 * #492 Create Report 报表保存 / 加载 / 删除面板（Mantine 9 Popover）。
 */
import { useContext, useState } from "react";
import { ActionIcon, Button, Group, Popover, Stack, Text, TextInput } from "@mantine/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";

import { ApiError } from "../lib/api";
import {
  deleteReportPreset,
  fetchSavedReports,
  saveReportPreset,
  type SaveReportPresetInput,
  type SavedReportPreset,
} from "../lib/report";
import { Icon } from "./icons";
import ConfirmDialog from "./ConfirmDialog";
import { EmptyOrErrorState } from "./ui-blocks/barrel";
import { DialogDepth, popupZIndex, useEscapeLayer } from "../lib/dialog-layer";

function PresetList({
  presets,
  loading,
  deleting,
  emptyLabel,
  onSelect,
  onDelete,
}: {
  presets: SavedReportPreset[];
  loading: boolean;
  deleting: boolean;
  emptyLabel: string;
  onSelect: (preset: SavedReportPreset) => void;
  onDelete: (preset: SavedReportPreset) => void;
}) {
  const { t } = useTranslation();
  if (loading) {
    return (
      <Text size="xs" c="dimmed" role="status" aria-busy="true" aria-live="polite">
        {t("report.saved.listLoading", { defaultValue: "Loading saved reports…" })}
      </Text>
    );
  }
  if (presets.length === 0) {
    return (
      <Text size="xs" c="dimmed" data-testid="saved-reports-empty">
        {emptyLabel}
      </Text>
    );
  }
  return (
    <Stack gap={4} mah={220} style={{ overflowY: "auto" }}>
      {presets.map((preset) => (
        <Group key={preset.id} justify="space-between" wrap="nowrap" gap="xs">
          <Button
            variant="subtle"
            size="xs"
            justify="flex-start"
            style={{ flex: 1, minWidth: 0 }}
            onClick={() => onSelect(preset)}
            data-testid={`saved-report-apply-${preset.name}`}
          >
            <Text size="xs" truncate>
              {preset.name}
            </Text>
          </Button>
          <ActionIcon
            size="md"
            variant="subtle"
            color="red"
            aria-label={t("report.saved.deleteAria", { name: preset.name, defaultValue: `Delete ${preset.name}` })}
            onClick={() => onDelete(preset)}
            disabled={deleting}
            data-testid={`saved-report-delete-${preset.name}`}
          >
            <Icon name="close" width={14} height={14} />
          </ActionIcon>
        </Group>
      ))}
    </Stack>
  );
}

function useSavedReportsState(opened: boolean) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  // Mutations keep actionable server validation/limit feedback (400/409) while falling back to
  // generic safe copy for network/5xx failures; load errors never echo upstream text.
  const describeMutationError = (error: unknown, fallbackKey: string, fallbackDefault: string): string => {
    if (error instanceof ApiError && error.status === 409) {
      return t("report.saved.limitOrBudget", {
        defaultValue: "Saved report limit or storage budget reached. Delete an unused report and retry.",
      });
    }
    if (error instanceof ApiError && error.status === 400) {
      return t("report.saved.invalidPayload", {
        defaultValue: "The saved report could not be accepted. Check its name and configuration.",
      });
    }
    return t(fallbackKey, { defaultValue: fallbackDefault });
  };
  const listQ = useQuery({ queryKey: ["saved-reports"], queryFn: fetchSavedReports, enabled: opened });
  const saveM = useMutation({
    mutationFn: (payload: SaveReportPresetInput) => saveReportPreset(payload),
    onSuccess: (reports) => {
      qc.setQueryData(["saved-reports"], reports);
      setErrorMsg(null);
    },
    onError: (error) => setErrorMsg(describeMutationError(error, "common.saveFailed", "Save failed")),
  });
  const deleteM = useMutation({
    mutationFn: (id: string) => deleteReportPreset(id),
    onSuccess: (reports) => {
      qc.setQueryData(["saved-reports"], reports);
      setErrorMsg(null);
    },
    onError: (error) => setErrorMsg(describeMutationError(error, "report.saved.deleteFailed", "Delete failed")),
  });
  return { listQ, saveM, deleteM, errorMsg };
}

function SavedReportsDropdownContent({
  name,
  setName,
  canSave,
  saving,
  errorMsg,
  listQ,
  deleting,
  onSave,
  onApply,
  onRequestDelete,
}: {
  name: string;
  setName: (v: string) => void;
  canSave: boolean;
  saving: boolean;
  errorMsg: string | null;
  listQ: ReturnType<typeof useSavedReportsState>["listQ"];
  deleting: boolean;
  onSave: () => void;
  onApply: (preset: SavedReportPreset) => void;
  onRequestDelete: (preset: SavedReportPreset) => void;
}) {
  const { t } = useTranslation();
  return (
    <Stack gap="xs">
      <Text size="sm" fw={600}>
        {t("report.create.savedReportsOnPanel")}
      </Text>
      <Group gap="xs" wrap="nowrap">
        <TextInput
          size="xs"
          style={{ flex: 1 }}
          label={t("report.saved.nameLabel", { defaultValue: "Report name" })}
          aria-label={t("report.saved.nameLabel", { defaultValue: "Report name" })}
          value={name}
          onChange={(e) => setName(e.currentTarget.value)}
          onKeyDown={(e) => e.key === "Enter" && onSave()}
          placeholder={t("common.name", { defaultValue: "Report name" })}
          data-testid="saved-report-name-input"
          maxLength={80}
        />
        <Button
          size="xs"
          onClick={onSave}
          disabled={!canSave || !name.trim() || saving}
          data-testid="saved-report-save-btn"
        >
          {t("common.save", { defaultValue: "Save" })}
        </Button>
      </Group>
      {errorMsg && (
        <Text size="xs" c="red" role="alert" data-testid="saved-reports-mutation-error">
          {errorMsg}
        </Text>
      )}
      {listQ.isError ? (
        <EmptyOrErrorState
          kind="error"
          testId="saved-reports-error"
          title={t("report.saved.listErrorTitle", { defaultValue: "Could not load saved reports" })}
          description={t("report.saved.listErrorDescription", {
            defaultValue: "Saved reports are temporarily unavailable. Retry without closing this panel.",
          })}
          actionLabel={t("common.retry", { defaultValue: "Retry" })}
          onAction={() => void listQ.refetch()}
        />
      ) : (
        <PresetList
          presets={listQ.data ?? []}
          loading={listQ.isLoading}
          deleting={deleting}
          emptyLabel={t("common.empty", { defaultValue: "No saved reports" })}
          onSelect={onApply}
          onDelete={onRequestDelete}
        />
      )}
    </Stack>
  );
}

function DeletePresetDialog({
  preset,
  busy,
  onCancel,
  onConfirm,
}: {
  preset: SavedReportPreset | null;
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const { t } = useTranslation();
  return (
    <ConfirmDialog
      open={preset !== null}
      title={t("report.saved.confirmTitle", { defaultValue: "Delete saved report" })}
      message={
        preset
          ? t("report.saved.confirmMessage", {
              name: preset.name,
              defaultValue: `Delete saved report "${preset.name}"?`,
            })
          : ""
      }
      confirmLabel={t("report.saved.delete", { defaultValue: "Delete" })}
      tone="danger"
      busy={busy}
      onCancel={onCancel}
      onConfirm={onConfirm}
    />
  );
}

function SavedReportsTrigger({ opened, onToggle }: { opened: boolean; onToggle: () => void }) {
  const { t } = useTranslation();
  return (
    <Popover.Target>
      <ActionIcon
        type="button"
        variant="default"
        size={36}
        className="tc-icon-btn"
        data-testid="saved-reports-trigger"
        title={t("report.create.savedReportsOnPanel")}
        aria-label={t("report.create.savedReportsOnPanel")}
        aria-expanded={opened}
        onClick={onToggle}
      >
        <Icon name="bookmark" width={18} height={18} className="mx-auto" />
      </ActionIcon>
    </Popover.Target>
  );
}

/**
 * Popover control for saving, loading, and deleting custom report presets in Create Report.
 */
export default function SavedReportsPopover({
  currentConfig,
  canSave,
  onApply,
}: {
  currentConfig: Omit<SaveReportPresetInput, "name">;
  canSave: boolean;
  onApply: (preset: SavedReportPreset) => void;
}) {
  const [opened, setOpened] = useState(false);
  const [name, setName] = useState("");
  const [pendingDelete, setPendingDelete] = useState<SavedReportPreset | null>(null);
  const depth = useContext(DialogDepth);
  // #1545：面板展开时作为 dialog 栈顶浮层独占 Escape（只收起面板，不惊动下层页面）。
  useEscapeLayer(() => setOpened(false), opened);
  const { listQ, saveM, deleteM, errorMsg } = useSavedReportsState(opened);

  const handleSave = () => {
    const trimmed = name.trim();
    if (!trimmed || !canSave || saveM.isPending) return;
    saveM.mutate({ ...currentConfig, name: trimmed }, { onSuccess: () => setName("") });
  };

  return (
    <>
      <Popover
        opened={opened}
        onChange={setOpened}
        position="bottom-start"
        width={320}
        withinPortal
        returnFocus
        // Esc 统一由 useEscapeLayer（dialog 栈顶）处理，关闭 Mantine 自带 Escape 监听避免重复关闭。
        closeOnEscape={false}
        zIndex={popupZIndex(depth)}
        middlewares={{ flip: true, shift: { padding: 12 } }}
        withArrow
        shadow="md"
      >
        <SavedReportsTrigger opened={opened} onToggle={() => setOpened((v) => !v)} />
        <Popover.Dropdown style={{ maxWidth: "calc(100vw - 24px)" }}>
          <SavedReportsDropdownContent
            name={name}
            setName={setName}
            canSave={canSave}
            saving={saveM.isPending}
            errorMsg={errorMsg}
            listQ={listQ}
            deleting={deleteM.isPending}
            onSave={handleSave}
            onApply={(preset) => {
              onApply(preset);
              setOpened(false);
            }}
            onRequestDelete={setPendingDelete}
          />
        </Popover.Dropdown>
      </Popover>
      <DeletePresetDialog
        preset={pendingDelete}
        busy={deleteM.isPending}
        onCancel={() => setPendingDelete(null)}
        onConfirm={() => {
          if (!pendingDelete) return;
          const id = pendingDelete.id;
          setPendingDelete(null);
          deleteM.mutate(id);
        }}
      />
    </>
  );
}
