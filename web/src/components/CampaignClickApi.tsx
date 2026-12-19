import { ActionIcon, Button, Textarea, TextInput } from "@mantine/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import {
  changeCampaignClickApiToken,
  getCampaignClickApiStatus,
  type CampaignClickApiAction,
  type CampaignClickApiStatus,
} from "../lib/campaign-click-api";
import { Icon } from "./icons";
import ConfirmDialog from "./ConfirmDialog";

const statusKey = (campaignId: string) => ["campaign-click-api", campaignId] as const;

export default function CampaignClickApi({ campaignId }: { campaignId: string | null }) {
  const queryClient = useQueryClient();
  const [pending, setPending] = useState<CampaignClickApiAction | null>(null);
  const [confirmAction, setConfirmAction] = useState<CampaignClickApiAction | null>(null);
  const [newToken, setNewToken] = useState("");
  const [error, setError] = useState("");
  const [uncertain, setUncertain] = useState(false);
  const [copied, setCopied] = useState<"token" | "endpoint" | null>(null);
  const query = useQuery({
    queryKey: statusKey(campaignId ?? "new"),
    queryFn: ({ signal }) => getCampaignClickApiStatus(campaignId!, signal),
    enabled: Boolean(campaignId),
    retry: false,
    staleTime: 0,
    refetchOnMount: "always",
  });

  const endpoint =
    typeof window === "undefined" ? "/click_api/v3" : new URL("/click_api/v3", window.location.origin).href;
  const status: CampaignClickApiStatus | null = campaignId ? (query.data ?? null) : null;
  const unavailable = Boolean(campaignId) && query.isError && !query.data;
  const busy = pending !== null;
  const actionsDisabled = !campaignId || !status || unavailable || query.isFetching || busy || uncertain;
  const statusLabel = !campaignId
    ? "Save first"
    : query.isLoading
      ? "Loading…"
      : unavailable
        ? "Unavailable"
        : status?.enabled
          ? "Enabled"
          : "Disabled";

  const runAction = async (action: CampaignClickApiAction) => {
    if (!campaignId || actionsDisabled) return;
    setPending(action);
    setError("");
    setNewToken("");
    setCopied(null);
    try {
      const result = await changeCampaignClickApiToken(campaignId, action);
      const rotatedToken = "token" in result ? result.token : "";
      const publicStatus: CampaignClickApiStatus = {
        ok: result.ok,
        enabled: result.enabled,
        has_token: result.has_token,
        issued_at: result.issued_at,
      };
      queryClient.setQueryData(statusKey(campaignId), publicStatus);
      setNewToken(rotatedToken);
      setUncertain(false);
    } catch {
      setUncertain(true);
      setError("Click API change could not be confirmed. Refresh its status before trying again.");
    } finally {
      setPending(null);
    }
  };

  const refresh = async () => {
    if (!campaignId || busy) return;
    setError("");
    setNewToken("");
    setCopied(null);
    const result = await query.refetch();
    if (result.isSuccess) setUncertain(false);
    else setError("Click API status is unavailable. Retry the status check.");
  };

  const copy = async (kind: "token" | "endpoint", value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(kind);
      setError("");
    } catch {
      setCopied(null);
      setError("Clipboard access failed. Select the value and copy it manually.");
    }
  };

  return (
    <section data-testid="campaign-click-api" className="mt-6 space-y-3 border-t border-[var(--tc-border)] pt-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-[var(--tc-text)]">Click API</h2>
        <span role="status" aria-label="Click API status" className="text-sm text-[var(--tc-muted)]">
          {statusLabel}
        </span>
      </div>
      {!campaignId ? (
        <div className="space-y-3">
          <p className="text-sm text-[var(--tc-muted)]">Save this Campaign before enabling Click API.</p>
          <Button type="button" disabled>
            Generate token
          </Button>
        </div>
      ) : (
        <>
          <p className="text-xs text-[var(--tc-muted)]">
            {status?.has_token
              ? "The API credential is never stored in the Campaign fields. Rotate it to replace the current credential."
              : "Generate a credential to enable the JSON click endpoint. The credential is shown only once."}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              disabled={actionsDisabled || busy}
              onClick={() => {
                if (status?.has_token) setConfirmAction("rotate");
                else void runAction("rotate");
              }}
            >
              {pending === "rotate" ? "Generating…" : status?.has_token ? "Rotate token" : "Generate token"}
            </Button>
            <Button
              type="button"
              variant="default"
              disabled={actionsDisabled || !status?.enabled}
              onClick={() => setConfirmAction("disable")}
            >
              Disable Click API
            </Button>
            <Button
              type="button"
              variant="default"
              disabled={actionsDisabled || !status?.has_token}
              onClick={() => setConfirmAction("revoke")}
            >
              Revoke token
            </Button>
            <ActionIcon
              variant="default"
              size="lg"
              aria-label="Refresh Click API status"
              title="Refresh Click API status"
              disabled={busy || query.isFetching}
              onClick={() => void refresh()}
            >
              <Icon name="refresh" width={16} height={16} />
            </ActionIcon>
          </div>
          {unavailable && (
            <p role="alert" className="text-sm text-[var(--tc-neg)]">
              Click API status is unavailable. Retry the status check before changing access.
            </p>
          )}
          {uncertain && error && (
            <p role="alert" className="text-sm text-[var(--tc-neg)]">
              {error}
            </p>
          )}
          {newToken && (
            <div className="space-y-2 border-l-2 border-[var(--tc-border)] pl-3">
              <p className="text-xs text-[var(--tc-muted)]">
                This credential is shown only once. Copy it before leaving this page.
              </p>
              <div className="flex min-w-0 items-center gap-2">
                <TextInput
                  readOnly
                  aria-label="New Click API token"
                  className="min-w-0 flex-1"
                  classNames={{ input: "font-mono text-xs" }}
                  value={newToken}
                  onFocus={(event) => event.currentTarget.select()}
                />
                <Button
                  type="button"
                  variant="default"
                  leftSection={<Icon name="copy" width={16} height={16} />}
                  onClick={() => void copy("token", newToken)}
                >
                  {copied === "token" ? "Copied" : "Copy token"}
                </Button>
              </div>
            </div>
          )}
          <div className="space-y-2">
            <label className="block space-y-1 text-xs text-[var(--tc-muted)]">
              <span>Click API endpoint</span>
              <span className="flex min-w-0 items-center gap-2">
                <TextInput
                  readOnly
                  aria-label="Click API endpoint"
                  className="min-w-0 flex-1"
                  classNames={{ input: "font-mono text-xs" }}
                  value={endpoint}
                />
                <Button
                  type="button"
                  variant="default"
                  leftSection={<Icon name="copy" width={16} height={16} />}
                  disabled={status?.enabled !== true}
                  onClick={() => void copy("endpoint", endpoint)}
                >
                  {copied === "endpoint" ? "Copied" : "Copy API endpoint"}
                </Button>
              </span>
            </label>
            <Textarea
              readOnly
              label="Request example"
              aria-label="Click API request example"
              rows={2}
              classNames={{ input: "font-mono text-xs" }}
              value={`curl -H 'Authorization: Bearer <CAMPAIGN_API_TOKEN>' '${endpoint}'`}
            />
          </div>
        </>
      )}
      {error && !uncertain && !unavailable && (
        <p role="alert" className="text-sm text-[var(--tc-neg)]">
          {error}
        </p>
      )}
      <ConfirmDialog
        open={confirmAction !== null}
        title={
          confirmAction === "rotate"
            ? "Rotate Click API token"
            : confirmAction === "disable"
              ? "Disable Click API"
              : "Revoke Click API token"
        }
        message={
          confirmAction === "rotate"
            ? "Rotating replaces the current Click API token immediately. External callers using the old token will fail."
            : confirmAction === "disable"
              ? "Disable Click API for this campaign? Incoming Click API requests will be rejected."
              : "Revoke the Click API token? External integrations using this credential will immediately stop working."
        }
        confirmLabel={confirmAction === "rotate" ? "Rotate" : confirmAction === "disable" ? "Disable" : "Revoke"}
        tone="danger"
        busy={pending !== null}
        onCancel={() => setConfirmAction(null)}
        onConfirm={() => {
          if (!confirmAction) return;
          const action = confirmAction;
          setConfirmAction(null);
          void runAction(action);
        }}
      />
    </section>
  );
}
