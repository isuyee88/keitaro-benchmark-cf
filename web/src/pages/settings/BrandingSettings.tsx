/**
 * @module web/src/pages/settings/BrandingSettings
 * Settings → Branding：Logo/Favicon 上传、预览与清除页面（F7 #6）。
 * 资产存 KV，服务端按魔数校验，前端只做提前提示；更新时间按展示时区统一格式化。
 */
import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, FileButton } from "@mantine/core";
import { useTranslation } from "react-i18next";

import { assetSrc, type BrandingKind } from "../../lib/branding";
import {
  BRANDING_MAX_BYTES,
  deleteBranding,
  fetchBrandingAdmin,
  fileError,
  uploadBranding,
} from "../../lib/branding-admin";
import { formatDateTime } from "../../lib/display-format";
import { safeErrorMessage } from "../../lib/safe-error";
import { useDisplayTimezone } from "../../lib/display-timezone";
import { SettingsRow, SettingsShell } from "./SettingsShell";
import ConfirmDialog from "../../components/ConfirmDialog";

const ACCEPT: Record<BrandingKind, string> = {
  logo: ".png,.svg,image/png,image/svg+xml",
  favicon: ".png,.svg,.ico,image/png,image/svg+xml,image/x-icon",
};

/** 品牌资产（Logo / Favicon）上传、预览与移除设置页。 */
export default function BrandingSettings() {
  const { t } = useTranslation();
  useDisplayTimezone();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["branding-admin"], queryFn: fetchBrandingAdmin, retry: false });
  const logoResetRef = useRef<() => void>(null);
  const faviconResetRef = useRef<() => void>(null);
  const [error, setError] = useState<{ kind: BrandingKind; message: string } | null>(null);
  const [confirmKind, setConfirmKind] = useState<BrandingKind | null>(null);
  const kindText = (kind: BrandingKind) =>
    kind === "logo"
      ? t("settings.branding.kindLogo", { defaultValue: "logo" })
      : t("settings.branding.kindFavicon", { defaultValue: "favicon" });
  const hintText: Record<BrandingKind, string> = {
    logo: t("settings.branding.hintLogo", { defaultValue: ".png, .svg (recommended 51x17px, max 512 KB)" }),
    favicon: t("settings.branding.hintFavicon", {
      defaultValue: ".ico, .png, .svg (recommended 16x16px, max 512 KB)",
    }),
  };

  const invalidate = () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: ["branding-admin"] }),
      qc.invalidateQueries({ queryKey: ["branding"] }),
    ]);

  const upload = useMutation({
    mutationFn: ({ kind, file }: { kind: BrandingKind; file: File }) => uploadBranding(kind, file),
    onSuccess: async () => {
      setError(null);
      await invalidate();
    },
    onError: (e, vars) => setError({ kind: vars.kind, message: safeErrorMessage(e) }),
  });

  const remove = useMutation({
    mutationFn: (kind: BrandingKind) => deleteBranding(kind),
    onSuccess: async () => {
      setError(null);
      await invalidate();
    },
    onError: (e, kind) => setError({ kind, message: safeErrorMessage(e) }),
  });

  const onPick = (kind: BrandingKind, file: File | undefined) => {
    if (!file) return;
    const local = fileError(kind, file);
    if (local) {
      setError({ kind, message: local });
      return;
    }
    setError(null);
    upload.mutate({ kind, file });
  };

  const assets = q.data?.assets;
  const pending = upload.isPending || remove.isPending;

  const row = (kind: BrandingKind, label: string) => {
    const asset = assets?.[kind] ?? null;
    const busy = upload.isPending && upload.variables?.kind === kind;
    const removing = remove.isPending && remove.variables === kind;
    const resetRef = kind === "logo" ? logoResetRef : faviconResetRef;
    const kindLabel = kindText(kind);
    return (
      <SettingsRow label={label}>
        <div className="space-y-2">
          <div className="flex items-center gap-2">
            <FileButton
              resetRef={resetRef}
              accept={ACCEPT[kind]}
              disabled={pending || q.isLoading}
              inputProps={{ "data-testid": `branding-${kind}-input` } as Record<string, string>}
              onChange={(file) => {
                onPick(kind, file ?? undefined);
                resetRef.current?.();
              }}
            >
              {(props) => (
                <Button
                  {...props}
                  type="button"
                  variant="default"
                  data-testid={`branding-${kind}`}
                  disabled={pending || q.isLoading}
                >
                  {busy
                    ? t("settings.branding.uploading", { defaultValue: "Uploading…" })
                    : t("settings.branding.chooseFile", { defaultValue: "Choose file" })}
                </Button>
              )}
            </FileButton>
            {asset && (
              <Button
                type="button"
                variant="subtle"
                color="red"
                size="xs"
                data-testid={`branding-${kind}-remove`}
                disabled={pending}
                onClick={() => setConfirmKind(kind)}
              >
                {removing
                  ? t("settings.branding.removing", { defaultValue: "Removing…" })
                  : t("settings.branding.remove", { defaultValue: "Remove" })}
              </Button>
            )}
          </div>
          {asset ? (
            <div className="flex flex-wrap items-end gap-3 lg:flex-nowrap">
              <img
                src={assetSrc(asset)}
                alt={t("settings.branding.current", { kind: kindLabel, defaultValue: `Current ${kindLabel}` })}
                data-testid={`branding-${kind}-preview`}
                className={
                  kind === "logo" ? "max-h-12 max-w-[min(100%,220px)] object-contain" : "h-8 w-8 object-contain"
                }
              />
              <span className="min-w-0 break-words text-xs text-[var(--tc-muted)]">
                {asset.mime} · {(asset.size / 1024).toFixed(1)} KB ·{" "}
                <time dateTime={asset.updatedAt} title={asset.updatedAt}>
                  {formatDateTime(asset.updatedAt) || asset.updatedAt}
                </time>
              </span>
            </div>
          ) : (
            <p className="text-xs text-[var(--tc-text-muted)]" data-testid={`branding-${kind}-empty`}>
              {t("settings.branding.empty", { kind: kindLabel, defaultValue: `No ${kindLabel} uploaded.` })}
            </p>
          )}
          <p className="text-xs text-[var(--tc-text-muted)]">{hintText[kind]}</p>
          {error?.kind === kind && (
            <p role="alert" data-testid={`branding-${kind}-error`} className="text-sm text-[var(--tc-danger)]">
              {error.message}
            </p>
          )}
        </div>
      </SettingsRow>
    );
  };

  return (
    <SettingsShell title={t("settings.branding.title", { defaultValue: "Branding" })}>
      {q.isLoading ? (
        <div role="status" aria-busy="true" data-testid="branding-loading" className="space-y-4">
          <span className="sr-only">
            {t("settings.branding.loading", { defaultValue: "Loading branding assets…" })}
          </span>
          {[0, 1].map((row) => (
            <div key={row} className="space-y-2">
              <div className="h-4 w-28 animate-pulse rounded bg-[var(--tc-surface-muted)]" />
              <div className="h-9 w-32 animate-pulse rounded bg-[var(--tc-surface-muted)]" />
            </div>
          ))}
        </div>
      ) : q.error ? (
        <div
          role="alert"
          data-testid="branding-load-error"
          className="flex flex-wrap items-center gap-3 rounded-md border border-[var(--tc-danger-border)] bg-[var(--tc-danger-bg)] px-3 py-2 text-sm text-[var(--tc-danger)]"
        >
          <span>
            {t("settings.branding.loadFailed", {
              message: (q.error as Error).message,
              defaultValue: `Failed to load branding assets: ${(q.error as Error).message}`,
            })}
          </span>
          <Button variant="default" onClick={() => void q.refetch()} loading={q.isFetching}>
            {t("common.retry", { defaultValue: "Retry" })}
          </Button>
        </div>
      ) : (
        <>
          {row("logo", t("settings.branding.logo", { defaultValue: "Your logo" }))}
          {row("favicon", t("settings.branding.favicon", { defaultValue: "Favicon" }))}
          <p className="text-xs text-[var(--tc-text-muted)]">
            {t("settings.branding.note", {
              maxKb: Math.floor(BRANDING_MAX_BYTES / 1024),
              defaultValue: `Uploads are validated server-side by file signature (PNG / ICO / SVG, max ${Math.floor(BRANDING_MAX_BYTES / 1024)} KB) and used by the shell, login page and browser tab immediately.`,
            })}
          </p>
        </>
      )}
      <ConfirmDialog
        open={confirmKind !== null}
        title={
          confirmKind
            ? t("settings.branding.removeTitle", {
                kind: kindText(confirmKind),
                defaultValue: `Remove ${kindText(confirmKind)}`,
              })
            : t("settings.branding.remove", { defaultValue: "Remove" })
        }
        message={
          confirmKind
            ? t("settings.branding.removeConfirm", {
                kind: kindText(confirmKind),
                defaultValue: `Remove the current ${kindText(confirmKind)}?`,
              })
            : ""
        }
        confirmLabel={t("settings.branding.remove", { defaultValue: "Remove" })}
        tone="danger"
        busy={remove.isPending}
        onCancel={() => setConfirmKind(null)}
        onConfirm={() => {
          if (!confirmKind) return;
          remove.mutate(confirmKind, { onSettled: () => setConfirmKind(null) });
        }}
      />
    </SettingsShell>
  );
}
