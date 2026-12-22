/**
 * @module web/src/pages/settings/SettingsShell
 * Shared Settings page shell (header, help link, save bar, unsaved-changes guard) and form layout primitives.
 */
import type { ReactNode } from "react";
import { Button, Checkbox, NumberInput, Radio, UnstyledButton } from "@mantine/core";
import { useTranslation } from "react-i18next";

import { Icon } from "../../components/icons";
import ConfirmDialog from "../../components/ConfirmDialog";
import PageHeader from "../../components/PageHeader";
import { useHelp } from "../../components/HelpPanel";
import { useUnsavedChangesGuard } from "../../lib/entity-leave-guard";
import type { HelpTopic } from "../../lib/help";

function HelpLink({ help, onOpen }: { help: string; onOpen: () => void }) {
  return (
    <UnstyledButton
      type="button"
      className="tc-link inline-flex cursor-pointer items-center gap-1"
      onClick={onOpen}
      data-testid="settings-help"
    >
      <Icon name="external" width={14} height={14} />
      {help}
    </UnstyledButton>
  );
}

function hasShellActions(saved: boolean, dirty: boolean, onSave?: () => void): boolean {
  return Boolean((saved && !dirty) || onSave);
}

function ShellActions({
  saved,
  dirty,
  saving,
  onSave,
  savedLabel,
  savingLabel,
  saveLabel,
}: {
  saved: boolean;
  dirty: boolean;
  saving: boolean;
  onSave?: () => void;
  savedLabel: string;
  savingLabel: string;
  saveLabel: string;
}) {
  const showSaved = saved && !dirty;
  return (
    <>
      {showSaved && (
        <span
          role="status"
          data-testid="settings-saved-indicator"
          className="inline-flex items-center gap-1 text-sm font-medium text-[var(--tc-success-strong)]"
        >
          <Icon name="check" width={14} height={14} />
          {savedLabel}
        </span>
      )}
      {onSave && (
        <Button
          type="button"
          className="min-w-[61px]"
          color={showSaved ? "green" : undefined}
          leftSection={showSaved ? <Icon name="check" width={14} height={14} /> : undefined}
          onClick={onSave}
          disabled={saving || !dirty}
          data-testid="settings-save"
        >
          {saving ? savingLabel : saveLabel}
        </Button>
      )}
    </>
  );
}

/**
 * Unified Settings page shell with header, contextual help trigger, save button, and unsaved-changes guard.
 */
export function SettingsShell({
  title,
  pageId,
  help,
  helpTopic,
  children,
  dirty = false,
  saving = false,
  saved = false,
  error,
  onSave,
  footer,
  wide = false,
  unsavedMessage,
}: {
  title: string;
  pageId?: string;
  help?: string;
  /** In-app help topic opened by the header help link; defaults to general Settings. */
  helpTopic?: HelpTopic;
  children: ReactNode;
  dirty?: boolean;
  saving?: boolean;
  saved?: boolean;
  error?: string | null;
  onSave?: () => void;
  footer?: ReactNode;
  /** 表格页（Custom metrics / Conversion types / Geo DBs）占满内容区；表单页对齐全页编辑器 960px 内容宽度。 */
  wide?: boolean;
  /** #1546：覆盖「放弃未保存设置」确认文案（默认英文，与设置页既有文案一致）。 */
  unsavedMessage?: string;
}) {
  const { t } = useTranslation();
  const helpApi = useHelp();
  // dirty 由各设置子页派生（draft !== initial）；保存成功后 dirty 转 false，两个离开出口立即静默。
  const leaveGuard = useUnsavedChangesGuard({ dirty, message: unsavedMessage });
  const showActions = hasShellActions(saved, dirty, onSave);
  return (
    <section className="settings-page" data-testid={`settings-${pageId ?? title.toLowerCase().replace(/\s+/g, "-")}`}>
      <PageHeader
        title={title}
        actionsClassName="ml-auto flex items-center gap-3"
        help={help && <HelpLink help={help} onOpen={() => helpApi.open(helpTopic ?? "settings")} />}
        actions={
          showActions ? (
            <ShellActions
              saved={saved}
              dirty={dirty}
              saving={saving}
              onSave={onSave}
              savedLabel={t("settings.shell.saved")}
              savingLabel={t("settings.shell.saving")}
              saveLabel={t("common.save")}
            />
          ) : undefined
        }
      />

      {error && (
        <p role="alert" className="mb-4 text-sm text-[var(--tc-neg)]">
          {error}
        </p>
      )}

      <div className={wide ? "max-w-none" : "w-full max-w-[960px]"}>{children}</div>
      {footer}
      <ConfirmDialog {...leaveGuard.confirmProps} />
    </section>
  );
}

/**
 * 响应式表单行：左标签 220px，右控件自适应内容宽度，避免桌面大屏过度窄列留白。
 */
export function SettingsRow({
  label,
  htmlFor,
  children,
  hint,
  responsive = true,
}: {
  label: string;
  htmlFor?: string;
  children: ReactNode;
  hint?: string;
  responsive?: boolean;
}) {
  const Label = htmlFor ? "label" : "span";
  return (
    <div
      className={
        responsive
          ? "mb-6 grid min-w-0 grid-cols-1 items-start gap-x-6 gap-y-2 lg:grid-cols-[220px_minmax(0,1fr)]"
          : "mb-6 grid min-w-0 grid-cols-1 items-start gap-x-6 gap-y-2 lg:grid-cols-[220px_minmax(0,560px)]"
      }
    >
      <Label htmlFor={htmlFor} className="pt-0 text-sm text-[var(--tc-text)] lg:pt-[9px]">
        {label}
      </Label>
      <div className="min-w-0">
        {children}
        {hint && <p className="mt-1 text-xs text-[var(--tc-text-muted)]">{hint}</p>}
      </div>
    </div>
  );
}

/**
 * 分组卡片：采用清晰表面对比，避免勾选文字与底色融为一体。
 */
export function CheckCard({ children }: { children: ReactNode }) {
  return (
    <div className="mb-6 space-y-1.5 rounded-lg border border-[var(--tc-border)] bg-[var(--tc-surface)] p-3">
      {children}
    </div>
  );
}

/**
 * Checkbox row inside a {@link CheckCard} with active border highlight and optional hint text.
 */
export function CheckLine({
  checked,
  onChange,
  children,
  hint,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  children: ReactNode;
  hint?: string;
}) {
  // #1148：手写 checkbox → Mantine Checkbox。label 即启动按文案保持 getByLabel("Enable …")
  // 的可访问名；hint 走 description，保持既有「选中描边 + 弱字说明」的外观。
  return (
    <div
      className={`rounded-md border px-3 py-2 transition-[background-color,border-color] duration-150 ${
        checked
          ? "border-[var(--tc-accent)] bg-[color-mix(in_srgb,var(--tc-accent)_10%,var(--tc-surface))]"
          : "border-transparent hover:bg-[var(--tc-surface-muted)]"
      }`}
    >
      <Checkbox
        checked={checked}
        onChange={(e) => onChange(e.currentTarget.checked)}
        label={children}
        description={hint}
      />
    </div>
  );
}

/**
 * Numeric input with a fixed unit suffix (e.g., seconds, MB, days).
 */
export function UnitInput({
  value,
  onChange,
  unit,
  id,
  min = 0,
  max = 100000,
}: {
  value: number;
  onChange: (v: number) => void;
  unit: string;
  id?: string;
  min?: number;
  max?: number;
}) {
  // #1148：手写 input+单位盒 → Mantine NumberInput（保留 id 供 e2e #settings-* 定位，unit 走 suffix）。
  return (
    <NumberInput
      id={id}
      value={value}
      onChange={(v) => onChange(Number(v) || 0)}
      min={min}
      max={max}
      suffix={` ${unit}`}
      w={150}
      size="sm"
      hideControls={false}
    />
  );
}

/**
 * Inline radio option backed by Mantine Radio.
 */
export function RadioLine({
  name,
  value,
  current,
  onChange,
  children,
}: {
  name: string;
  value: string;
  current: string;
  onChange: (v: string) => void;
  children: ReactNode;
}) {
  // #1148：手写 radio → Mantine Radio（保留 name/value/checked 语义与可访问名，theme.spec 依赖）。
  return (
    <Radio
      name={name}
      value={value}
      checked={current === value}
      onChange={() => onChange(value)}
      label={children}
      className="mr-7"
    />
  );
}
