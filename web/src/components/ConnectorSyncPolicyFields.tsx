/**
 * @module web/src/components/ConnectorSyncPolicyFields
 * 网络源 / 成本源连接器面板共用的同步策略选择器、凭据字段、加载骨架、动作工具栏与状态反馈原语。
 */
import type { ReactNode } from "react";
import { Button, NativeSelect, PasswordInput, Skeleton, TextInput, UnstyledButton } from "@mantine/core";
import { useTranslation } from "react-i18next";

import ConfirmDialog from "./ConfirmDialog";

/**
 * 已保存连接器凭据的只读脱敏元信息。
 */
export interface ConnectorCredentialMeta {
  hasStoredCredential: boolean;
  hint: string;
  updatedAt: string | null;
}

/**
 * 已保存凭据提示徽标与清除按钮。
 */
export function StoredCredentialBadge({
  cred,
  busy,
  onClear,
}: {
  cred?: ConnectorCredentialMeta;
  busy: boolean;
  onClear: () => void;
}) {
  const { t } = useTranslation();
  if (!cred?.hasStoredCredential) return null;
  return (
    <span className="flex items-center gap-1 text-[var(--tc-pos)]">
      {t("connectors.stored", { hint: cred.hint })}
      <UnstyledButton className="tc-link text-xs" disabled={busy} onClick={onClear}>
        {t("connectors.clear")}
      </UnstyledButton>
    </span>
  );
}

/**
 * 连接器同步模式、更新策略与定时间隔选择器组。
 */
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
  const { t } = useTranslation();
  return (
    <>
      <NativeSelect
        label={t("connectors.syncMode")}
        size="sm"
        value={syncMode}
        onChange={(e) => onChangeMode(e.currentTarget.value as "manual" | "scheduled")}
      >
        <option value="manual">{t("connectors.mode.manual")}</option>
        <option value="scheduled">{t("connectors.mode.scheduled")}</option>
      </NativeSelect>
      <NativeSelect
        label={policyLabel}
        size="sm"
        value={updatePolicy}
        onChange={(e) => onChangePolicy(e.currentTarget.value as P)}
      >
        {policyOptions.map((opt) => (
          <option key={opt.value} value={opt.value}>
            {opt.label}
          </option>
        ))}
      </NativeSelect>
      {syncMode === "scheduled" && (
        <NativeSelect
          label={t("connectors.autoInterval")}
          size="sm"
          className="sm:col-span-2"
          value={syncIntervalMinutes}
          onChange={(e) => onChangeInterval(Number(e.currentTarget.value))}
        >
          {[15, 30, 60, 360, 1440].map((minutes) => (
            <option key={minutes} value={minutes}>
              {t(`connectors.interval.${minutes}`)}
            </option>
          ))}
        </NativeSelect>
      )}
    </>
  );
}

// ── #1546 连接器安全原语（网络源 / 成本源两个面板共用）────────────────────────
// 读取中只显示骨架、读取失败只读 + Retry：两类状态都不渲染可编辑空表单，避免用空默认值
// 覆盖已存连接器；其余状态反馈统一 role=status / role=alert。

/**
 * 连接器配置读取中骨架屏与读取失败只读重试视图。
 */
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
  const { t } = useTranslation();
  if (pending)
    return (
      <div className="space-y-2" data-testid={`${testIdPrefix}-loading`} aria-busy="true">
        <p role="status" className="text-xs text-[var(--tc-text-muted)]">
          {t("connectors.loading")}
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
        {t("connectors.loadFailed", { message: error })}
      </p>
      <p className="text-xs text-[var(--tc-text-muted)]">{t("connectors.readonly")}</p>
      <Button size="sm" variant="default" data-testid={`${testIdPrefix}-retry`} onClick={onRetry}>
        {t("common.retry")}
      </Button>
    </div>
  );
}

/**
 * 清除已保存连接器凭据的二次确认弹窗。
 */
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
  const { t } = useTranslation();
  return (
    <ConfirmDialog
      open={open}
      title={t("connectors.clearTitle")}
      message={message}
      confirmLabel={t("connectors.clearConfirm")}
      tone="danger"
      busy={busy}
      onCancel={onCancel}
      onConfirm={onConfirm}
    />
  );
}

/**
 * 连接器操作工具栏按钮描述。
 */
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
  const { t } = useTranslation();
  return (
    <div className="flex flex-wrap items-center gap-2 pt-1">
      <Button
        variant="filled"
        size="sm"
        disabled={busy || save.disabled}
        onClick={save.onClick}
        data-testid={save.testId}
      >
        {saving ? t("connectors.saving") : save.label}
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

/**
 * 联盟网络 API 连接器认证与同步表单状态。
 */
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

/**
 * 联盟网络 API 连接器基础地址、令牌与同步策略字段组。
 */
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
  const { t } = useTranslation();
  const policyOptions = [
    { value: "upsert" as const, label: t("connectors.networkPolicy.upsert") },
    { value: "create_only" as const, label: t("connectors.networkPolicy.createOnly") },
    { value: "preview_only" as const, label: t("connectors.networkPolicy.previewOnly") },
  ];
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      <TextInput
        label={t("connectors.apiBaseUrl")}
        type="url"
        placeholder={t("connectors.apiBaseUrlPlaceholder")}
        value={form.baseUrl}
        onChange={(e) => onChange({ baseUrl: e.currentTarget.value })}
        size="sm"
        className="font-mono"
      />
      <div className="space-y-1">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs text-[var(--tc-text-muted)]">{t("connectors.apiTokenEncrypted")}</span>
          <StoredCredentialBadge cred={cred} busy={busy} onClear={onClear} />
        </div>
        <PasswordInput
          aria-label={t("connectors.apiTokenEncrypted")}
          placeholder={
            cred?.hasStoredCredential
              ? t("connectors.apiTokenKeepStored", { hint: cred.hint })
              : t("connectors.bearerToken")
          }
          value={form.apiToken}
          onChange={(e) => onChange({ apiToken: e.currentTarget.value })}
          size="sm"
          data-testid="connector-api-token"
        />
      </div>
      <SyncPolicySelectors
        syncMode={form.syncMode}
        syncIntervalMinutes={form.syncIntervalMinutes}
        updatePolicy={form.updatePolicy}
        policyLabel={t("connectors.offerUpdatePolicy")}
        policyOptions={policyOptions}
        onChangeMode={(syncMode) => onChange({ syncMode })}
        onChangeInterval={(syncIntervalMinutes) => onChange({ syncIntervalMinutes })}
        onChangePolicy={(updatePolicy) => onChange({ updatePolicy })}
      />
    </div>
  );
}

/**
 * 流量源 API 凭据字段组（按数据源类型切换 Token 或用户名/密码模式）。
 */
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
  const { t } = useTranslation();
  const isPassword = kind === "activerevenue";
  return (
    <div className="space-y-2 sm:col-span-2">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <span className="font-medium text-[var(--tc-text)]">{t("connectors.apiCredentials")}</span>
        <StoredCredentialBadge cred={cred} busy={busy} onClear={onClear} />
      </div>
      {isPassword ? (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <TextInput
            aria-label={t("connectors.apiUsername")}
            placeholder={cred?.hasStoredCredential ? t("connectors.keepUsername") : t("connectors.apiUsername")}
            value={username}
            onChange={(e) => onUsernameChange(e.currentTarget.value)}
            size="sm"
          />
          <PasswordInput
            aria-label={t("connectors.apiPassword")}
            placeholder={cred?.hasStoredCredential ? t("connectors.keepPassword") : t("connectors.apiPassword")}
            value={password}
            onChange={(e) => onPasswordChange(e.currentTarget.value)}
            size="sm"
          />
        </div>
      ) : (
        <PasswordInput
          aria-label={t("connectors.apiToken")}
          placeholder={
            cred?.hasStoredCredential
              ? t("connectors.keepToken", { hint: cred.hint })
              : t("connectors.tokenPlaceholder")
          }
          value={apiToken}
          onChange={(e) => onTokenChange(e.currentTarget.value)}
          size="sm"
          classNames={{ input: "font-mono" }}
          data-testid="source-connector-api-token"
        />
      )}
    </div>
  );
}
