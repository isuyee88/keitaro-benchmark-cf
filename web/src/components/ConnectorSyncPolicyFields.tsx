import type { ReactNode } from "react";
import { Button, PasswordInput, Skeleton, TextInput } from "@mantine/core";

import ConfirmDialog from "./ConfirmDialog";

export interface ConnectorCredentialMeta {
  hasStoredCredential: boolean;
  hint: string;
  updatedAt: string | null;
}

export function StoredCredentialBadge({
  cred,
  busy,
  onClear,
}: {
  cred?: ConnectorCredentialMeta;
  busy: boolean;
  onClear: () => void;
}) {
  if (!cred?.hasStoredCredential) return null;
  return (
    <span className="flex items-center gap-1 text-[var(--tc-pos)]">
      Stored ({cred.hint})
      <button type="button" className="tc-link text-xs" disabled={busy} onClick={onClear}>
        Clear
      </button>
    </span>
  );
}

export function SyncPolicySelectors<P extends string>({
  syncMode,
  syncIntervalMinutes,
  updatePolicy,
  policyLabel,
  policyOptions,
  onChangeMode,
  onChangeInterval,
  onChangePolicy,
}: {
  syncMode: "manual" | "scheduled";
  syncIntervalMinutes: number;
  updatePolicy: P;
  policyLabel: string;
  policyOptions: ReadonlyArray<{ value: P; label: string }>;
  onChangeMode: (v: "manual" | "scheduled") => void;
  onChangeInterval: (v: number) => void;
  onChangePolicy: (v: P) => void;
}) {
  return (
    <>
      <label className="block text-xs text-[var(--tc-text-muted)]">
        Sync Mode
        <select
          className="tc-input mt-1 w-full"
          value={syncMode}
          onChange={(e) => onChangeMode(e.target.value as "manual" | "scheduled")}
        >
          <option value="manual">Manual only</option>
          <option value="scheduled">Scheduled (Auto)</option>
        </select>
      </label>
      <label className="block text-xs text-[var(--tc-text-muted)]">
        {policyLabel}
        <select
          className="tc-input mt-1 w-full"
          value={updatePolicy}
          onChange={(e) => onChangePolicy(e.target.value as P)}
        >
          {policyOptions.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
      </label>
      {syncMode === "scheduled" && (
        <label className="block text-xs text-[var(--tc-text-muted)] sm:col-span-2">
          Auto-Sync Interval
          <select
            className="tc-input mt-1 w-full"
            value={syncIntervalMinutes}
            onChange={(e) => onChangeInterval(Number(e.target.value))}
          >
            <option value={15}>Every 15 minutes</option>
            <option value={30}>Every 30 minutes</option>
            <option value={60}>Every 1 hour</option>
            <option value={360}>Every 6 hours</option>
            <option value={1440}>Every 24 hours</option>
          </select>
        </label>
      )}
    </>
  );
}

// ── #1546 连接器安全原语（网络源 / 成本源两个面板共用）────────────────────────
// 读取中只显示骨架、读取失败只读 + Retry：两类状态都不渲染可编辑空表单，避免用空默认值
// 覆盖已存连接器；其余状态反馈统一 role=status / role=alert。

export function ConnectorLoadState({
  pending,
  error,
  onRetry,
  testIdPrefix,
}: {
  pending: boolean;
  error: string | null;
  onRetry: () => void;
  testIdPrefix: string;
}) {
  if (pending)
    return (
      <div className="space-y-2" data-testid={`${testIdPrefix}-loading`} aria-busy="true">
        <p role="status" className="text-xs text-[var(--tc-text-muted)]">
          Loading connector configuration…
        </p>
        <Skeleton height={36} radius="sm" />
        <Skeleton height={36} radius="sm" />
        <Skeleton height={92} radius="sm" />
      </div>
    );
  if (!error) return null;
  return (
    <div className="space-y-2 text-sm" data-testid={`${testIdPrefix}-failed`}>
      <p role="alert" className="text-[var(--tc-neg)]">
        Connector configuration could not be loaded: {error}
      </p>
      <p className="text-xs text-[var(--tc-text-muted)]">
        The stored connector is read-only until it loads successfully; nothing can be saved over it.
      </p>
      <Button size="sm" variant="default" data-testid={`${testIdPrefix}-retry`} onClick={onRetry}>
        Retry
      </Button>
    </div>
  );
}

export function ConnectorCredentialClearDialog({
  open,
  busy,
  message,
  onCancel,
  onConfirm,
}: {
  open: boolean;
  busy: boolean;
  message: string;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <ConfirmDialog
      open={open}
      title="Clear stored credential"
      message={message}
      confirmLabel="Clear credential"
      tone="danger"
      busy={busy}
      onCancel={onCancel}
      onConfirm={onConfirm}
    />
  );
}

export interface ConnectorToolbarAction {
  label: string;
  onClick: () => void;
  testId?: string;
  disabled?: boolean;
}

/** 保存/偏好预览/应用/余额动作栏；新增按钮统一 Mantine Button（不再新增手写 tc-* 控件）。 */
export function ConnectorActionToolbar({
  busy,
  saving,
  save,
  preview,
  apply,
  balance,
}: {
  busy: boolean;
  saving: boolean;
  save: ConnectorToolbarAction;
  preview?: ConnectorToolbarAction;
  apply?: ConnectorToolbarAction;
  balance?: ConnectorToolbarAction;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2 pt-1">
      <Button
        variant="filled"
        size="sm"
        disabled={busy || save.disabled}
        onClick={save.onClick}
        data-testid={save.testId}
      >
        {saving ? "Saving…" : save.label}
      </Button>
      {preview && (
        <Button
          variant="default"
          size="sm"
          disabled={busy || preview.disabled}
          onClick={preview.onClick}
          data-testid={preview.testId}
        >
          {preview.label}
        </Button>
      )}
      {apply && (
        <Button
          variant="default"
          size="sm"
          disabled={busy || apply.disabled}
          onClick={apply.onClick}
          data-testid={apply.testId}
        >
          {apply.label}
        </Button>
      )}
      {balance && (
        <Button
          variant="default"
          size="sm"
          disabled={busy || balance.disabled}
          onClick={balance.onClick}
          data-testid={balance.testId}
        >
          {balance.label}
        </Button>
      )}
    </div>
  );
}

/** 保存/同步反馈：成功 role=status、失败 role=alert；children 放最后同步时间/同步摘要等只读结果。 */
export function ConnectorFeedback({
  notice,
  error,
  testIdPrefix,
  children,
}: {
  notice: string | null;
  error: string | null;
  testIdPrefix: string;
  children?: ReactNode;
}) {
  return (
    <>
      {children}
      {notice && (
        <p role="status" data-testid={`${testIdPrefix}-notice`} className="text-xs text-[var(--tc-pos)]">
          {notice}
        </p>
      )}
      {error && (
        <p role="alert" data-testid={`${testIdPrefix}-error`} className="text-xs text-[var(--tc-neg)]">
          {error}
        </p>
      )}
    </>
  );
}

// ── #1546 连接器表单字段与凭据区（Network / Source 两个面板共用）───────────────
// 把两块面板各自重复的字段组件收敛到这里，保证 loading/error 只读约束与 Clear 确认行为同源。

export interface NetworkConnectorAuthForm {
  kind: "generic_csv" | "generic_json";
  baseUrl: string;
  apiToken: string;
  offersUrl: string;
  conversionsUrl: string;
  balanceUrl: string;
  itemsPath: string;
  syncMode: "manual" | "scheduled";
  syncIntervalMinutes: number;
  updatePolicy: "upsert" | "create_only" | "preview_only";
}

const NETWORK_POLICY_OPTIONS = [
  { value: "upsert" as const, label: "Upsert (Create + Update)" },
  { value: "create_only" as const, label: "Create only (Keep existing edits)" },
  { value: "preview_only" as const, label: "Preview only" },
];

export function NetworkConnectorAuthFields({
  form,
  cred,
  onChange,
  onClear,
  busy,
}: {
  form: NetworkConnectorAuthForm;
  cred?: ConnectorCredentialMeta;
  onChange: (patch: Partial<NetworkConnectorAuthForm>) => void;
  onClear: () => void;
  busy: boolean;
}) {
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      <TextInput
        label="API Base URL (optional)"
        type="url"
        placeholder="https://api.network.example"
        value={form.baseUrl}
        onChange={(e) => onChange({ baseUrl: e.target.value })}
        size="sm"
        className="font-mono"
      />
      <div className="space-y-1">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs text-[var(--tc-text-muted)]">API Token (Encrypted in D1)</span>
          <StoredCredentialBadge cred={cred} busy={busy} onClear={onClear} />
        </div>
        <PasswordInput
          aria-label="API Token (Encrypted in D1)"
          placeholder={cred?.hasStoredCredential ? `Keep stored (${cred.hint})` : "Bearer API Token"}
          value={form.apiToken}
          onChange={(e) => onChange({ apiToken: e.target.value })}
          size="sm"
          data-testid="connector-api-token"
        />
      </div>
      <SyncPolicySelectors
        syncMode={form.syncMode}
        syncIntervalMinutes={form.syncIntervalMinutes}
        updatePolicy={form.updatePolicy}
        policyLabel="Offer Update Policy"
        policyOptions={NETWORK_POLICY_OPTIONS}
        onChangeMode={(syncMode) => onChange({ syncMode })}
        onChangeInterval={(syncIntervalMinutes) => onChange({ syncIntervalMinutes })}
        onChangePolicy={(updatePolicy) => onChange({ updatePolicy })}
      />
    </div>
  );
}

export function SourceCredentialFields({
  kind,
  apiToken,
  username,
  password,
  cred,
  busy,
  onTokenChange,
  onUsernameChange,
  onPasswordChange,
  onClear,
}: {
  kind: string;
  apiToken: string;
  username: string;
  password: string;
  cred?: ConnectorCredentialMeta;
  busy: boolean;
  onTokenChange: (value: string) => void;
  onUsernameChange: (value: string) => void;
  onPasswordChange: (value: string) => void;
  onClear: () => void;
}) {
  const isPassword = kind === "activerevenue";
  return (
    <div className="space-y-2 sm:col-span-2">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <span className="font-medium text-[var(--tc-text)]">API Credentials (AES-256-GCM Encrypted in D1)</span>
        <StoredCredentialBadge cred={cred} busy={busy} onClear={onClear} />
      </div>
      {isPassword ? (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <TextInput
            aria-label="API Username"
            placeholder={cred?.hasStoredCredential ? "Leave blank to keep stored username" : "API Username"}
            value={username}
            onChange={(e) => onUsernameChange(e.target.value)}
            size="sm"
          />
          <PasswordInput
            aria-label="API Password"
            placeholder={cred?.hasStoredCredential ? "Leave blank to keep stored password" : "API Password"}
            value={password}
            onChange={(e) => onPasswordChange(e.target.value)}
            size="sm"
          />
        </div>
      ) : (
        <PasswordInput
          aria-label="API Token"
          placeholder={
            cred?.hasStoredCredential
              ? `Leave blank to keep stored token (${cred.hint})`
              : "Paste API Token (encrypted at rest in D1; falls back to Worker Secret if empty)"
          }
          value={apiToken}
          onChange={(e) => onTokenChange(e.target.value)}
          size="sm"
          classNames={{ input: "font-mono" }}
          data-testid="source-connector-api-token"
        />
      )}
    </div>
  );
}
