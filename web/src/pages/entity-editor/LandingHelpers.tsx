/**
 * @module web/src/pages/entity-editor/LandingHelpers
 * Landing-specific helper panels for ZIP archive upload/preview and external redirect Offer links.
 */
import { useState } from "react";
import { Button, FileInput } from "@mantine/core";
import { useMutation, useQuery } from "@tanstack/react-query";
import { getLandingZip, uploadLandingZip } from "../../lib/entities";
import { externalLandingOfferExample } from "../../lib/landing-delivery-form";
import { MAX_ZIP_BYTES } from "./constants";

/**
 * Props for {@link LandingZipPanel}.
 */
export interface LandingZipPanelProps {
  /** Landing record ID. */
  id: string;
  /** Current Landing HTML content used for sandboxed preview. */
  html: string;
}

/**
 * ZIP package upload, metadata display, and sandboxed HTML preview panel for local Landings.
 */
export function LandingZipPanel({ id, html }: LandingZipPanelProps) {
  const zipQ = useQuery({ queryKey: ["landing-zip", id], queryFn: () => getLandingZip(id), retry: false });
  const [clientError, setClientError] = useState("");
  const [preview, setPreview] = useState(false);
  const upload = useMutation({
    mutationFn: (file: File) => uploadLandingZip(id, file),
    onSuccess: () => void zipQ.refetch(),
  });

  const pick = (file: File | undefined) => {
    setClientError("");
    if (!file) return;
    if (!/\.zip$/i.test(file.name)) return setClientError("Only .zip archives are accepted.");
    if (file.size === 0 || file.size > MAX_ZIP_BYTES) return setClientError("ZIP size must be 1 byte..5 MiB.");
    upload.mutate(file);
  };

  return (
    <section data-testid="landing-zip-panel" className="mt-5 space-y-2 border-t border-[var(--tc-border)] pt-4">
      <h2 className="text-sm font-medium">ZIP package</h2>
      <p className="text-xs text-[var(--tc-muted)]">
        Upload a .zip package (max 5 MiB). The archive is stored as-is and is not extracted.
      </p>
      <FileInput
        accept=".zip,application/zip"
        aria-label="Landing ZIP"
        placeholder="Choose .zip archive"
        disabled={upload.isPending}
        onChange={(file) => pick(file ?? undefined)}
        size="sm"
        className="max-w-xs"
      />
      {(clientError || upload.error) && (
        <p role="alert" className="text-sm text-[var(--tc-neg)]">
          {clientError || (upload.error as Error).message}
        </p>
      )}
      {zipQ.data && (
        <p className="text-xs text-[var(--tc-muted)]" data-testid="landing-zip-meta">
          Uploaded: {zipQ.data.name} ({zipQ.data.size} bytes)
        </p>
      )}
      <div>
        <Button
          type="button"
          variant="default"
          disabled={!html.trim()}
          title={html.trim() ? undefined : "Add HTML content to preview"}
          onClick={() => setPreview((v) => !v)}
        >
          {preview ? "Hide preview" : "Preview"}
        </Button>
        {preview && html.trim() && (
          <iframe
            title="Landing preview"
            data-testid="landing-preview"
            sandbox=""
            srcDoc={html}
            className="mt-2 h-[320px] w-full rounded border border-[var(--tc-border)] bg-[var(--tc-surface)]"
          />
        )}
      </div>
    </section>
  );
}

/**
 * External CTA endpoint snippet and copy control for Redirect Landings.
 */
export function ExternalLandingOfferLink() {
  const [copied, setCopied] = useState(false);
  return (
    <details className="mt-5 space-y-3 rounded border border-[var(--tc-border)] p-4" open>
      <summary className="cursor-pointer text-sm font-medium">External Landing Offer link</summary>
      <p className="text-xs text-[var(--tc-muted)]">
        Forward the single _cta capability to this fixed Tracker CTA endpoint. Do not provide an Offer URL or take the
        tracker origin from query parameters. Keep the no-referrer policy on the external page.
      </p>
      <pre className="whitespace-pre-wrap break-words text-xs" data-testid="external-landing-offer-example">
        {externalLandingOfferExample(window.location.origin)}
      </pre>
      <Button
        type="button"
        variant="default"
        onClick={() => {
          void navigator.clipboard
            .writeText(externalLandingOfferExample(window.location.origin))
            .then(() => setCopied(true))
            .catch(() => setCopied(false));
        }}
      >
        {copied ? "Copied" : "Copy Offer link code"}
      </Button>
    </details>
  );
}
