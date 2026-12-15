// BrandingSettings.tsx —— Settings → Branding：Logo/Favicon 上传、预览、清除（F7 #6）。
// 资产存 KV（见 src/lib/branding.ts 选型说明）；服务端按魔数校验，前端只做提前提示。
import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@mantine/core";

import { assetSrc, type BrandingKind } from "../../lib/branding";
import {
  BRANDING_MAX_BYTES,
  deleteBranding,
  fetchBrandingAdmin,
  fileError,
  uploadBranding,
} from "../../lib/branding-admin";
import { SettingsRow, SettingsShell } from "./SettingsShell";
import ConfirmDialog from "../../components/ConfirmDialog";

const ACCEPT: Record<BrandingKind, string> = {
  logo: ".png,.svg,image/png,image/svg+xml",
  favicon: ".png,.svg,.ico,image/png,image/svg+xml,image/x-icon",
};

const HINT: Record<BrandingKind, string> = {
  logo: ".png, .svg (recommended 51x17px, max 512 KB)",
  favicon: ".ico, .png, .svg (recommended 16x16px, max 512 KB)",
};

export default function BrandingSettings() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["branding-admin"], queryFn: fetchBrandingAdmin, retry: false });
  const logoInput = useRef<HTMLInputElement>(null);
  const faviconInput = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<{ kind: BrandingKind; message: string } | null>(null);
  const [confirmKind, setConfirmKind] = useState<BrandingKind | null>(null);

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
    onError: (e, vars) => setError({ kind: vars.kind, message: (e as Error).message }),
  });

  const remove = useMutation({
    mutationFn: (kind: BrandingKind) => deleteBranding(kind),
    onSuccess: async () => {
      setError(null);
      await invalidate();
    },
    onError: (e, kind) => setError({ kind, message: (e as Error).message }),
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
    const input = kind === "logo" ? logoInput : faviconInput;
    return (
      <SettingsRow label={label}>
        <div className="space-y-2">
          <input
            ref={input}
            type="file"
            accept={ACCEPT[kind]}
            data-testid={`branding-${kind}-input`}
            className="sr-only"
            onChange={(e) => {
              onPick(kind, e.target.files?.[0]);
              e.target.value = "";
            }}
          />
          <div className="flex items-center gap-2">
            <button
              type="button"
              className="tc-btn"
              data-testid={`branding-${kind}`}
              disabled={pending || q.isLoading}
              onClick={() => input.current?.click()}
            >
              {busy ? "Uploading…" : "Choose file"}
            </button>
            {asset && (
              <button
                type="button"
                className="text-sm text-[var(--tc-danger)]"
                data-testid={`branding-${kind}-remove`}
                disabled={pending}
                onClick={() => setConfirmKind(kind)}
              >
                {removing ? "Removing…" : "Remove"}
              </button>
            )}
          </div>
          {asset ? (
            <div className="flex flex-wrap items-end gap-3 lg:flex-nowrap">
              <img
                src={assetSrc(asset)}
                alt={`Current ${kind}`}
                data-testid={`branding-${kind}-preview`}
                className={
                  kind === "logo" ? "max-h-12 max-w-[min(100%,220px)] object-contain" : "h-8 w-8 object-contain"
                }
              />
              <span className="min-w-0 break-words text-xs text-[var(--tc-muted)]">
                {asset.mime} · {(asset.size / 1024).toFixed(1)} KB · {new Date(asset.updatedAt).toLocaleString()}
              </span>
            </div>
          ) : (
            <p className="text-xs text-[var(--tc-text-muted)]" data-testid={`branding-${kind}-empty`}>
              No {kind} uploaded.
            </p>
          )}
          <p className="text-xs text-[var(--tc-text-muted)]">{HINT[kind]}</p>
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
    <SettingsShell title="Branding">
      {q.isLoading ? (
        <div role="status" aria-busy="true" data-testid="branding-loading" className="space-y-4">
          <span className="sr-only">Loading branding assets…</span>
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
          <span>Failed to load branding assets: {(q.error as Error).message}</span>
          <Button variant="default" onClick={() => void q.refetch()} loading={q.isFetching}>
            Retry
          </Button>
        </div>
      ) : (
        <>
          {row("logo", "Your logo")}
          {row("favicon", "Favicon")}
          <p className="text-xs text-[var(--tc-text-muted)]">
            Uploads are validated server-side by file signature (PNG / ICO / SVG, max{" "}
            {Math.floor(BRANDING_MAX_BYTES / 1024)} KB) and used by the shell, login page and browser tab immediately.
          </p>
        </>
      )}
      <ConfirmDialog
        open={confirmKind !== null}
        title={confirmKind ? `Remove ${confirmKind}` : "Remove"}
        message={confirmKind ? `Remove the current ${confirmKind}?` : ""}
        confirmLabel="Remove"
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
