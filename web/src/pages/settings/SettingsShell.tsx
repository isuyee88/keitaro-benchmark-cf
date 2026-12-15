// SettingsShell.tsx —— M6.4 设置页统一头：28px 标题 + 帮助链接 + 右上绿色 Save。
// 参考几何：标题 x=256，Save 贴右；表单区宽 588（标签列 211 + 控件列 374）。
import { useEffect, type ReactNode } from "react";
import { useBlocker } from "react-router";
import { Checkbox, NumberInput, Radio } from "@mantine/core";

import { Icon } from "../../components/icons";
import { useHelp } from "../../components/HelpPanel";
import ConfirmDialog from "../../components/ConfirmDialog";
import type { HelpTopic } from "../../lib/help";

function UnsavedChangesGuard({ dirty }: { dirty: boolean }) {
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) => dirty && currentLocation.pathname !== nextLocation.pathname,
  );

  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [dirty]);

  return (
    <ConfirmDialog
      open={blocker.state === "blocked"}
      title="Unsaved changes"
      message="You have unsaved settings changes. Leave this page and discard them?"
      confirmLabel="Discard changes"
      cancelLabel="Stay"
      tone="danger"
      onCancel={() => blocker.reset?.()}
      onConfirm={() => blocker.proceed?.()}
    />
  );
}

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
  /** 表格页（Custom metrics / Conversion types / Geo DBs）占满内容区；表单页保持 588px。 */
  wide?: boolean;
}) {
  const helpApi = useHelp();
  return (
    <section className="settings-page" data-testid={`settings-${pageId ?? title.toLowerCase().replace(/\s+/g, "-")}`}>
      <UnsavedChangesGuard dirty={dirty} />
      <header className="mb-5 flex flex-wrap items-center gap-x-4 gap-y-2 lg:flex-nowrap">
        <h1 className="page-title mb-0">{title}</h1>
        {help && (
          <a
            className="tc-link inline-flex items-center gap-1"
            href="#"
            onClick={(e) => {
              e.preventDefault();
              helpApi.open(helpTopic ?? "settings");
            }}
            data-testid="settings-help"
          >
            <Icon name="external" width={14} height={14} />
            {help}
          </a>
        )}
        <div className="ml-auto flex items-center gap-3">
          {saved && !dirty && <span className="text-sm text-[var(--tc-muted)]">Saved</span>}
          {onSave && (
            <button
              type="button"
              className="tc-btn tc-btn-primary min-w-[61px]"
              onClick={onSave}
              disabled={saving || !dirty}
              data-testid="settings-save"
            >
              {saving ? "Saving…" : "Save"}
            </button>
          )}
        </div>
      </header>

      {error && (
        <p role="alert" className="mb-4 text-sm text-[var(--tc-neg)]">
          {error}
        </p>
      )}

      <div className={wide ? "max-w-none" : "max-w-[588px]"}>{children}</div>
      {footer}
    </section>
  );
}

/** 参考表单行：左标签 211px，右控件 374px。 */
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
          ? "mb-6 grid min-w-0 grid-cols-1 items-start gap-y-2 lg:grid-cols-[211px_minmax(0,374px)]"
          : "mb-6 grid min-w-0 grid-cols-1 items-start gap-y-2 lg:grid-cols-[211px_374px]"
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

/** 分组卡片：采用清晰表面对比，避免勾选文字与底色融为一体。 */
export function CheckCard({ children }: { children: ReactNode }) {
  return (
    <div className="mb-6 space-y-1.5 rounded-lg border border-[var(--tc-border)] bg-[var(--tc-surface)] p-3">
      {children}
    </div>
  );
}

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
