// SourceConnectorFields.tsx —— 成本自动同步连接器的平台/凭据/同步策略字段。
// #1549：从 SourceCostConnectorPanel 拆出字段区，文案全部走 i18n，避免面板文件超出 max-lines。
import { NativeSelect, TextInput } from "@mantine/core";
import { useTranslation } from "react-i18next";

import { SourceCredentialFields, SyncPolicySelectors, type ConnectorCredentialMeta } from "./ConnectorSyncPolicyFields";

export type SourceConnectorKind = "trillion" | "activerevenue" | "propellerads";
export type SyncMode = "manual" | "scheduled";
export type UpdatePolicy = "upsert" | "preview_only";

export interface FormState {
  kind: SourceConnectorKind;
  baseUrl: string;
  apiToken: string;
  username: string;
  password: string;
  secretRef: string;
  usernameRef: string;
  passwordRef: string;
  currency: string;
  syncMode: SyncMode;
  syncIntervalMinutes: number;
  updatePolicy: UpdatePolicy;
}

export const DEFAULT_REFS: Record<SourceConnectorKind, Partial<FormState>> = {
  trillion: {
    secretRef: "TRILLION_API_KEY",
    baseUrl: "https://trillion.com/api.html",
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
};

export const BASE_FORM: Omit<FormState, "kind"> = {
  baseUrl: "",
  apiToken: "",
  username: "",
  password: "",
  secretRef: "",
  usernameRef: "",
  passwordRef: "",
  currency: "USD",
  syncMode: "manual",
  syncIntervalMinutes: 60,
  updatePolicy: "upsert",
};

export function fromConfig(cfg: ({ kind: SourceConnectorKind } & Partial<FormState>) | null | undefined): FormState {
  const kind = cfg?.kind ?? "trillion";
  const merged = { ...BASE_FORM, ...DEFAULT_REFS[kind], ...cfg, kind };
  return { ...merged, apiToken: "", username: "", password: "" };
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
        data={[
          { value: "trillion", label: "Trillion Direct" },
          { value: "activerevenue", label: "ActiveRevenue (XmlClickReports)" },
          { value: "propellerads", label: "PropellerAds (SSP v5)" },
        ]}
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
