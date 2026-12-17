/**
 * @module web/src/components/PostbackModal
 * Settings → Postback URL 弹层：展示 POST JSON 端点、x-postback-key 与参数别名标签编辑器。
 */
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ActionIcon, Button, TextInput } from "@mantine/core";
import { useTranslation } from "react-i18next";

import { Icon } from "./icons";
import Modal from "./Modal";
import ConfirmDialog from "./ConfirmDialog";
import { EmptyOrErrorState } from "./ui-blocks/barrel";
import { ApiError } from "../lib/api";
import { fetchSettings, saveSettings, type PostbackAliases, type PostbackSettings } from "../lib/settings";
import { settingsRetryOptions } from "../lib/settings-retry";
import { closeIntent } from "../lib/dialog-layer";

function AliasTags({
  label,
  values,
  onChange,
  onDraftChange,
}: {
  label: string;
  values: string[];
  onChange: (v: string[]) => void;
  onDraftChange: (v: string) => void;
}) {
  const { t } = useTranslation();
  const [text, setText] = useState("");
  const add = () => {
    const v = text.trim();
    if (!v) return;
    if (!values.includes(v)) onChange([...values, v]);
    setText("");
    onDraftChange("");
  };
  return (
    <div className="mb-3 grid grid-cols-[90px_1fr] items-start gap-3">
      <span className="pt-2 text-sm">{label}</span>
      <div className="min-h-[38px] rounded-md border border-[var(--tc-border)] p-1.5">
        <div className="flex flex-wrap items-center gap-1.5">
          {values.map((v) => (
            <span key={v} className="inline-flex items-center gap-1 rounded bg-[var(--tc-active)] px-2 py-1 text-xs">
              {v}
              <ActionIcon
                variant="subtle"
                color="gray"
                size="xs"
                aria-label={t("postback.aliasRemoveAria", { label, value: v })}
                onClick={() => onChange(values.filter((x) => x !== v))}
              >
                ×
              </ActionIcon>
            </span>
          ))}
          <TextInput
            variant="unstyled"
            size="xs"
            className="min-w-[140px] flex-1"
            aria-label={t("postback.aliasAddAria", { label })}
            value={text}
            placeholder={t("postback.aliasPlaceholder")}
            onChange={(e) => {
              setText(e.currentTarget.value);
              onDraftChange(e.currentTarget.value);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === ",") {
                e.preventDefault();
                add();
              }
            }}
            onBlur={add}
          />
        </div>
      </div>
    </div>
  );
}

/** Settings → Postback URL 配置弹层。 */
export default function PostbackModal({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["settings"], queryFn: fetchSettings, ...settingsRetryOptions });
  const [aliases, setAliases] = useState<PostbackAliases | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [copiedKey, setCopiedKey] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [draftTexts, setDraftTexts] = useState<Record<string, string>>({});

  // #84：查询返回载入别名——渲染期重置模式（React 官方推荐，替代 effect 内 setState）。
  // seenQData 初值 null=未捕获：PostbackModal 从已加载 settings 缓存的页面打开时，
  // 首渲染 q.data 即 truthy（queryKey ["settings"] 与 SettingsPage 共享缓存），
  // 初值若捕获 q.data 则差异恒不成立——条件须以「未捕获」为前提。
  const [seenQData, setSeenQData] = useState<unknown>(null);
  if (q.data && seenQData === null) {
    setSeenQData(q.data);
    setAliases(q.data.settings.postback.aliases);
  }

  const url = q.data ? `${window.location.origin}${q.data.postback.path}` : "";
  const key = q.data?.postback.key ?? "";
  // #1545：别名草稿与已加载（服务端）别名不一致即视为未保存；关闭前确认，进行中禁止关闭。
  const serverAliases = q.data?.settings.postback.aliases ?? null;
  const pendingAliasText = Object.values(draftTexts).some((value) => value.trim().length > 0);
  const dirty =
    pendingAliasText ||
    (aliases !== null && serverAliases !== null && JSON.stringify(aliases) !== JSON.stringify(serverAliases));
  const setAliasDraft = (label: string, value: string) =>
    setDraftTexts((current) => (current[label] === value ? current : { ...current, [label]: value }));
  const getTemplate =
    q.data && aliases
      ? `${url}?key=<POSTBACK_KEY>&${encodeURIComponent(aliases.subid[0] ?? "subid")}={click_id}&${encodeURIComponent(aliases.tid[0] ?? "transaction_id")}={transaction_id}&${encodeURIComponent(aliases.status[0] ?? "status")}={status}&${encodeURIComponent(aliases.payout[0] ?? "payout")}={payout}&${encodeURIComponent(aliases.date[0] ?? "date")}={date}`
      : "";
  const template = `POST ${url}\nContent-Type: application/json\nx-postback-key: ${key || "<POSTBACK_KEY>"}\n\n{\n  "clickId": "{{click_id}}",\n  "conversionId": "{{transaction_id}}",\n  "status": "{{status}}",\n  "payout": {{payout}},\n  "revenue": {{revenue}}\n}`;

  const save = async () => {
    if (!aliases) return;
    setSaving(true);
    setError(null);
    try {
      await saveSettings("postback", { aliases } satisfies PostbackSettings);
      await qc.invalidateQueries({ queryKey: ["settings"] });
      onClose();
    } catch (e) {
      // 不回显上游错误原文：400/409 给可操作文案，其余走安全兜底。
      setError(
        e instanceof ApiError && e.status === 409
          ? t("postback.saveConflict", {
              defaultValue: "Postback settings changed or conflict with another update. Reload and retry.",
            })
          : e instanceof ApiError && e.status === 400
            ? t("postback.saveInvalid", {
                defaultValue: "The postback aliases were rejected. Check the alias values and retry.",
              })
            : t("postback.saveFailed", {
                defaultValue: "Could not save postback settings. Retry without closing this dialog.",
              }),
      );
    } finally {
      setSaving(false);
    }
  };

  const requestClose = () => {
    const intent = closeIntent(saving, dirty);
    if (intent === "ignore") return;
    if (intent === "confirm") {
      setConfirmDiscard(true);
      return;
    }
    onClose();
  };

  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      setError(t("postback.clipboardUnavailable"));
    }
  };

  const copyKey = async () => {
    if (!key) return;
    try {
      await navigator.clipboard.writeText(key);
      setCopiedKey(true);
      window.setTimeout(() => setCopiedKey(false), 1500);
    } catch {
      setError(t("postback.clipboardUnavailable"));
    }
  };

  return (
    <Modal
      title={t("postback.title")}
      onClose={requestClose}
      closeDisabled={saving}
      footer={
        q.data && aliases ? (
          <div className="flex justify-end gap-2">
            <Button variant="default" onClick={requestClose} disabled={saving}>
              {t("common.cancel")}
            </Button>
            <Button onClick={save} disabled={saving} data-testid="postback-save">
              {saving ? t("common.saving") : t("common.save")}
            </Button>
          </div>
        ) : undefined
      }
    >
      {q.isLoading && <p className="text-sm text-[var(--tc-muted)]">{t("common.loading")}</p>}
      {q.error != null && (
        <EmptyOrErrorState
          kind="error"
          testId="postback-load-error"
          title={t("postback.loadFailedTitle", { defaultValue: "Could not load postback settings" })}
          description={t("postback.loadFailedDescription", {
            defaultValue: "Postback settings are temporarily unavailable. Retry without closing this dialog.",
          })}
          actionLabel={t("common.retry", { defaultValue: "Retry" })}
          onAction={() => void q.refetch()}
        />
      )}
      {q.data && aliases && (
        <div data-testid="postback-panel">
          <label className="mb-2 block text-sm" htmlFor="postback-url">
            {t("postback.url")}
          </label>
          <div className="mb-4 flex items-center gap-2">
            <TextInput id="postback-url" className="flex-1" readOnly value={url} />
            <ActionIcon variant="default" size="lg" aria-label={t("postback.copyUrlAria")} onClick={() => copy(url)}>
              <Icon name="copy" width={16} height={16} />
            </ActionIcon>
          </div>

          <div className="mb-4 flex flex-wrap items-center gap-2 text-sm">
            <span>{t("postback.key")}</span>
            <code
              className="break-all rounded border border-[var(--tc-border)] bg-[var(--tc-surface-muted)] px-2 py-0.5 font-mono text-xs"
              data-testid="postback-key-plain"
            >
              {key || t("postback.notConfigured")}
            </code>
            <Button
              size="xs"
              aria-label={t("postback.copyKeyAria")}
              title={t("postback.copyKeyTitle")}
              onClick={copyKey}
              disabled={!key}
              data-testid="postback-key-copy"
            >
              {copiedKey ? t("postback.copied") : t("postback.copy")}
            </Button>
          </div>

          <h3 className="mb-3 text-lg font-medium">{t("postback.parameters")}</h3>
          <p className="mb-3 text-xs text-[var(--tc-text-muted)]">{t("postback.parametersHint")}</p>
          <div className="mb-4">
            <AliasTags
              label="subid"
              values={aliases.subid}
              onChange={(v) => setAliases({ ...aliases, subid: v })}
              onDraftChange={(v) => setAliasDraft("subid", v)}
            />
            <AliasTags
              label="status"
              values={aliases.status}
              onChange={(v) => setAliases({ ...aliases, status: v })}
              onDraftChange={(v) => setAliasDraft("status", v)}
            />
            <AliasTags
              label="payout"
              values={aliases.payout}
              onChange={(v) => setAliases({ ...aliases, payout: v })}
              onDraftChange={(v) => setAliasDraft("payout", v)}
            />
            <AliasTags
              label="tid"
              values={aliases.tid}
              onChange={(v) => setAliases({ ...aliases, tid: v })}
              onDraftChange={(v) => setAliasDraft("tid", v)}
            />
            <AliasTags
              label="date"
              values={aliases.date}
              onChange={(v) => setAliases({ ...aliases, date: v })}
              onDraftChange={(v) => setAliasDraft("date", v)}
            />
          </div>

          <details className="mb-4 rounded-md bg-[var(--tc-active)] p-3">
            <summary className="cursor-pointer text-sm">{t("postback.getTemplate")}</summary>
            <pre className="mt-2 overflow-x-auto whitespace-pre-wrap text-xs text-[var(--tc-muted)]">{getTemplate}</pre>
          </details>
          <details className="mb-4 rounded-md bg-[var(--tc-active)] p-3">
            <summary className="cursor-pointer text-sm">{t("postback.postTemplate")}</summary>
            <pre className="mt-2 overflow-x-auto whitespace-pre-wrap text-xs text-[var(--tc-muted)]">{template}</pre>
          </details>

          {error && (
            <p role="alert" className="mb-3 text-sm text-[var(--tc-neg)]">
              {error}
            </p>
          )}
        </div>
      )}
      <ConfirmDialog
        open={confirmDiscard}
        title={t("postback.discardTitle", { defaultValue: "Discard unsaved changes?" })}
        message={t("postback.discardMessage", {
          defaultValue: "You have unsaved postback alias changes. Discard them and close?",
        })}
        confirmLabel={t("common.discard", { defaultValue: "Discard" })}
        cancelLabel={t("common.keepEditing", { defaultValue: "Keep editing" })}
        tone="danger"
        onCancel={() => setConfirmDiscard(false)}
        onConfirm={() => {
          setConfirmDiscard(false);
          onClose();
        }}
      />
    </Modal>
  );
}
