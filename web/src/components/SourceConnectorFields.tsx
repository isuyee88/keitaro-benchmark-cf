// SourceConnectorFields.tsx —— 成本自动同步连接器的平台/凭据/同步策略字段。
// #1549：从 SourceCostConnectorPanel 拆出字段区，文案全部走 i18n，避免面板文件超出 max-lines。
// #1193 F2：新增 Taboola / Outbrain / MGID / Meta / TikTok 的 account/marketer/advertiser/authMode/apiVersion 字段，
// 以及新平台凭据区（client id/secret、app id/secret、refresh token）；已有 3 个平台字段与默认值保持不变。
import { NativeSelect, PasswordInput, TextInput } from "@mantine/core";
import { useTranslation } from "react-i18next";
import type { TrafficSourceConnectorKind } from "../../../shared/source-connectors";

import {
  SourceCredentialFields,
  StoredCredentialBadge,
  SyncPolicySelectors,
  type ConnectorCredentialMeta,
} from "./ConnectorSyncPolicyFields";
import { formatCampaignMapText } from "./SourceCampaignMapEditor";

export type SourceConnectorKind = TrafficSourceConnectorKind;
export type SourceAuthMode = "token" | "client_credentials" | "password" | "oauth";
export type SyncMode = "manual" | "scheduled";
export type UpdatePolicy = "upsert" | "preview_only";

export interface FormState {
  kind: SourceConnectorKind;
  baseUrl: string;
  apiToken: string;
  username: string;
  password: string;
  refreshToken: string;
  secretRef: string;
  usernameRef: string;
  passwordRef: string;
  refreshTokenRef: string;
  accountId: string;
  marketerId: string;
  advertiserId: string;
  authMode: SourceAuthMode;
  apiVersion: string;
  currency: string;
  syncMode: SyncMode;
  syncIntervalMinutes: number;
  updatePolicy: UpdatePolicy;
  campaignMapText: string;
}

/** 新平台允许的鉴权模式；已有 3 个平台不在表内（UI 不渲染 authMode，也不提交该字段）。 */
export const AUTH_MODES_BY_KIND: Partial<Record<SourceConnectorKind, readonly SourceAuthMode[]>> = {
  taboola: ["client_credentials", "token"],
  outbrain: ["token", "password"],
  mgid: ["token"],
  meta: ["token", "oauth"],
  tiktok: ["token", "oauth"],
};

export function isNewSourceKind(kind: SourceConnectorKind): boolean {
  return Boolean(AUTH_MODES_BY_KIND[kind]);
}

export const DEFAULT_REFS: Record<SourceConnectorKind, Partial<FormState>> = {
  trillion: {
    secretRef: "TRILLION_API_KEY",
    baseUrl: "https://www.trillion.com/api.html",
    usernameRef: "",
    passwordRef: "",
  },
  oddbytes: {
    secretRef: "ODDBYTES_API_KEY",
    baseUrl: "https://api.oddbytes.com/?v3=reports",
    usernameRef: "",
    passwordRef: "",
  },
  propellerads: {
    secretRef: "SSP_API_TOKEN",
    baseUrl: "https://ssp-api.propellerads.com/v5",
    usernameRef: "",
    passwordRef: "",
  },
  activerevenue: {
    secretRef: "",
    baseUrl: "https://api.activerevenue.com",
    usernameRef: "activerevenue_USER",
    passwordRef: "activerevenue_password",
  },
  taboola: {
    secretRef: "",
    usernameRef: "TABOOLA_CLIENT_ID",
    passwordRef: "TABOOLA_CLIENT_SECRET",
    baseUrl: "https://backstage.taboola.com",
    authMode: "client_credentials",
    accountId: "",
  },
  outbrain: {
    secretRef: "OUTBRAIN_TOKEN",
    usernameRef: "OUTBRAIN_USER",
    passwordRef: "OUTBRAIN_PASSWORD",
    baseUrl: "https://api.outbrain.com/amplify/v0.1",
    authMode: "token",
    marketerId: "",
  },
  mgid: {
    secretRef: "MGID_API_TOKEN",
    usernameRef: "",
    passwordRef: "",
    baseUrl: "https://api.mgid.com",
    authMode: "token",
    accountId: "",
  },
  meta: {
    secretRef: "META_ACCESS_TOKEN",
    usernameRef: "META_APP_ID",
    passwordRef: "META_APP_SECRET",
    baseUrl: "https://graph.facebook.com",
    authMode: "token",
    advertiserId: "",
    apiVersion: "v23.0",
  },
  tiktok: {
    secretRef: "TIKTOK_ACCESS_TOKEN",
    usernameRef: "TIKTOK_APP_ID",
    passwordRef: "TIKTOK_APP_SECRET",
    refreshTokenRef: "TIKTOK_REFRESH_TOKEN",
    baseUrl: "https://business-api.tiktok.com",
    authMode: "token",
    advertiserId: "",
    apiVersion: "v1.3",
  },
};

export const BASE_FORM: Omit<FormState, "kind"> = {
  baseUrl: "",
  apiToken: "",
  username: "",
  password: "",
  refreshToken: "",
  secretRef: "",
  usernameRef: "",
  passwordRef: "",
  refreshTokenRef: "",
  accountId: "",
  marketerId: "",
  advertiserId: "",
  authMode: "token",
  apiVersion: "",
  currency: "USD",
  syncMode: "manual",
  syncIntervalMinutes: 60,
  updatePolicy: "upsert",
  campaignMapText: "",
};

export function fromConfig(
  cfg: ({ kind: SourceConnectorKind; campaignMap?: Record<string, string> } & Partial<FormState>) | null | undefined,
): FormState {
  const kind = cfg?.kind ?? "trillion";
  const { campaignMap, ...rest } = cfg ?? {};
  const merged = { ...BASE_FORM, ...DEFAULT_REFS[kind], ...rest, kind };
  return {
    ...merged,
    apiToken: "",
    username: "",
    password: "",
    refreshToken: "",
    campaignMapText: formatCampaignMapText(campaignMap),
  };
}

const KIND_OPTIONS: ReadonlyArray<{ value: SourceConnectorKind; label: string }> = [
  { value: "trillion", label: "Trillion Direct" },
  { value: "oddbytes", label: "OddBytes (SOAP v3 Reports)" },
  { value: "activerevenue", label: "ActiveRevenue (XmlClickReports)" },
  { value: "propellerads", label: "PropellerAds (SSP v5)" },
  { value: "taboola", label: "Taboola (Backstage)" },
  { value: "outbrain", label: "Outbrain (Amplify)" },
  { value: "mgid", label: "MGID (v1)" },
  { value: "meta", label: "Meta Ads (Graph Insights)" },
  { value: "tiktok", label: "TikTok Ads (Marketing API)" },
];

/** 新平台凭据区：按鉴权模式切换 client/app 凭据、refresh token 与 access token。 */
function PlatformCredentialFields({
  form,
  cred,
  busy,
  onChange,
  onClear,
}: {
  form: FormState;
  cred?: ConnectorCredentialMeta;
  busy: boolean;
  onChange: (patch: Partial<FormState>) => void;
  onClear: () => void;
}) {
  const { t } = useTranslation();
  const oauthStyle =
    form.authMode === "client_credentials" || form.authMode === "password" || form.authMode === "oauth";
  const oauthAppKind = (form.kind === "meta" || form.kind === "tiktok") && form.authMode === "oauth";
  const usesIdSecret = oauthStyle;
  const usesToken = !usesIdSecret || oauthAppKind;
  const usesRefresh = form.kind === "tiktok" && form.authMode === "oauth";
  const idLabel = form.kind === "outbrain" ? t("sourceConnector.usernameLabel") : t("sourceConnector.clientId");
  const secretLabel = form.kind === "outbrain" ? t("sourceConnector.passwordLabel") : t("sourceConnector.clientSecret");
  const tokenPlaceholder = cred?.hasStoredCredential
    ? t("connectors.keepToken", { hint: cred.hint })
    : t("connectors.tokenPlaceholder");
  return (
    <div className="space-y-2 sm:col-span-2">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <span className="font-medium text-[var(--tc-text)]">{t("connectors.apiCredentials")}</span>
        <StoredCredentialBadge cred={cred} busy={busy} onClear={onClear} />
      </div>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {usesIdSecret && (
          <>
            <TextInput
              aria-label={idLabel}
              label={idLabel}
              value={form.username}
              onChange={(e) => onChange({ username: e.currentTarget.value })}
              size="sm"
              data-testid="source-connector-client-id"
            />
            <PasswordInput
              aria-label={secretLabel}
              label={secretLabel}
              value={form.password}
              onChange={(e) => onChange({ password: e.currentTarget.value })}
              size="sm"
              data-testid="source-connector-client-secret"
            />
          </>
        )}
        {usesRefresh && (
          <PasswordInput
            className="sm:col-span-2"
            aria-label={t("sourceConnector.refreshToken")}
            label={t("sourceConnector.refreshToken")}
            value={form.refreshToken}
            onChange={(e) => onChange({ refreshToken: e.currentTarget.value })}
            size="sm"
            data-testid="source-connector-refresh-token"
          />
        )}
        {usesToken && (
          <PasswordInput
            className="sm:col-span-2"
            aria-label={t("sourceConnector.accessToken")}
            label={t("sourceConnector.accessToken")}
            placeholder={tokenPlaceholder}
            value={form.apiToken}
            onChange={(e) => onChange({ apiToken: e.currentTarget.value })}
            size="sm"
            classNames={{ input: "font-mono" }}
            data-testid="source-connector-api-token"
          />
        )}
      </div>
    </div>
  );
}

/** 新平台目标 ID / 鉴权模式 / API 版本字段（按 kind 条件渲染）。 */
function SourceIdentityFields({ form, onChange }: { form: FormState; onChange: (patch: Partial<FormState>) => void }) {
  const { t } = useTranslation();
  const authModes = AUTH_MODES_BY_KIND[form.kind];
  return (
    <>
      {(form.kind === "taboola" || form.kind === "mgid") && (
        <TextInput
          label={t("sourceConnector.accountId")}
          value={form.accountId}
          onChange={(e) => onChange({ accountId: e.currentTarget.value })}
          size="sm"
          classNames={{ input: "font-mono text-xs" }}
          data-testid="source-connector-account-id"
        />
      )}
      {form.kind === "outbrain" && (
        <TextInput
          label={t("sourceConnector.marketerId")}
          value={form.marketerId}
          onChange={(e) => onChange({ marketerId: e.currentTarget.value })}
          size="sm"
          classNames={{ input: "font-mono text-xs" }}
          data-testid="source-connector-marketer-id"
        />
      )}
      {(form.kind === "meta" || form.kind === "tiktok") && (
        <TextInput
          label={t("sourceConnector.advertiserId")}
          placeholder={t("sourceConnector.advertiserIdPlaceholder")}
          value={form.advertiserId}
          onChange={(e) => onChange({ advertiserId: e.currentTarget.value })}
          size="sm"
          classNames={{ input: "font-mono text-xs" }}
          data-testid="source-connector-advertiser-id"
        />
      )}
      {authModes && authModes.length > 1 && (
        <NativeSelect
          label={t("sourceConnector.authMode")}
          value={form.authMode}
          onChange={(e) => onChange({ authMode: e.currentTarget.value as SourceAuthMode })}
          data-testid="source-connector-auth-mode"
        >
          {authModes.map((mode) => (
            <option key={mode} value={mode}>
              {t(`sourceConnector.authMode.${mode}`)}
            </option>
          ))}
        </NativeSelect>
      )}
      {(form.kind === "meta" || form.kind === "tiktok") && (
        <TextInput
          label={t("sourceConnector.apiVersion")}
          placeholder={DEFAULT_REFS[form.kind].apiVersion}
          value={form.apiVersion}
          onChange={(e) => onChange({ apiVersion: e.currentTarget.value })}
          size="sm"
          classNames={{ input: "font-mono text-xs" }}
          data-testid="source-connector-api-version"
        />
      )}
    </>
  );
}

export function ConnectorInputs({
  form,
  cred,
  onChange,
  onClear,
  busy,
}: {
  form: FormState;
  cred?: ConnectorCredentialMeta;
  onChange: (patch: Partial<FormState>) => void;
  onClear: () => void;
  busy: boolean;
}) {
  const { t } = useTranslation();
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      <NativeSelect
        label={t("sourceConnector.platform")}
        value={form.kind}
        onChange={(e) => {
          const nextKind = e.currentTarget.value as SourceConnectorKind;
          onChange({ kind: nextKind, ...DEFAULT_REFS[nextKind] });
        }}
        data={KIND_OPTIONS}
        data-testid="source-connector-kind"
      />
      <TextInput
        label={t("sourceConnector.currency")}
        type="text"
        classNames={{ input: "uppercase" }}
        maxLength={3}
        value={form.currency}
        onChange={(e) => onChange({ currency: e.target.value })}
      />
      <TextInput
        label={t("sourceConnector.baseUrl")}
        type="url"
        className="sm:col-span-2"
        classNames={{ input: "font-mono text-xs" }}
        placeholder={DEFAULT_REFS[form.kind].baseUrl}
        value={form.baseUrl}
        onChange={(e) => onChange({ baseUrl: e.target.value })}
      />
      <SourceIdentityFields form={form} onChange={onChange} />
      {isNewSourceKind(form.kind) ? (
        <PlatformCredentialFields form={form} cred={cred} busy={busy} onChange={onChange} onClear={onClear} />
      ) : (
        <SourceCredentialFields
          kind={form.kind}
          apiToken={form.apiToken}
          username={form.username}
          password={form.password}
          cred={cred}
          busy={busy}
          onTokenChange={(value) => onChange({ apiToken: value })}
          onUsernameChange={(value) => onChange({ username: value })}
          onPasswordChange={(value) => onChange({ password: value })}
          onClear={onClear}
        />
      )}
      <SyncPolicySelectors
        syncMode={form.syncMode}
        syncIntervalMinutes={form.syncIntervalMinutes}
        updatePolicy={form.updatePolicy}
        policyLabel={t("connectors.updatePolicy")}
        policyOptions={[
          { value: "upsert" as const, label: t("connectors.sourcePolicy.upsert") },
          { value: "preview_only" as const, label: t("connectors.sourcePolicy.previewOnly") },
        ]}
        onChangeMode={(syncMode) => onChange({ syncMode })}
        onChangeInterval={(syncIntervalMinutes) => onChange({ syncIntervalMinutes })}
        onChangePolicy={(updatePolicy) => onChange({ updatePolicy })}
      />
    </div>
  );
}
