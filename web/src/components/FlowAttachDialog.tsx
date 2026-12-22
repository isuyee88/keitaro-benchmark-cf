/**
 * @module web/src/components/FlowAttachDialog
 * Modal picker for attaching existing shared Flows to a Campaign.
 */
import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, Checkbox, TextInput } from "@mantine/core";

import Modal from "./Modal";
import ConfirmDialog from "./ConfirmDialog";
import TcDataTable from "./TcDataTable";
import { listEntitiesPage, type EntityRow } from "../lib/entities";
import { attachFlowToCampaigns } from "../lib/flow-associations";
import { cloneFlow } from "../lib/flow-clone";
import { flowCampaignIds } from "../lib/flow-membership";
import { refreshEntityCache } from "../lib/entity-cache";
import { closeIntent } from "../lib/dialog-layer";
import { safeErrorMessage } from "../lib/safe-error";

/**
 * Attach existing shared Flows to the Campaign open in the editor.
 *
 * A Flow is a shared object, so "adding a Flow to a Campaign" is a `campaign_flows` write, not a
 * copy: `POST /flows/:id/attach` links the same Flow and republishes this Campaign's routing.
 * Search and the favourite quick area both come from the flows list endpoint because it already
 * reports each Flow's current membership (`campaign_ids`) — the favourite *catalog* endpoint
 * returns template metadata for cloning, which is a different operation (Insert favourite).
 */
export default function FlowAttachDialog({
  campaignId,
  campaignName,
  onClose,
  onAttached,
}: {
  campaignId: string;
  campaignName: string;
  onClose: () => void;
  onAttached: () => void;
}) {
  const client = useQueryClient();
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [favouritesOnly, setFavouritesOnly] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [failure, setFailure] = useState<string | null>(null);
  const [result, setResult] = useState<{ attached: number; skipped: number; mode: "attach" | "copy" } | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);

  const flowsQ = useQuery({
    queryKey: ["entities", "flows", "attach-picker", query, favouritesOnly],
    queryFn: ({ signal }) =>
      listEntitiesPage("flows", {
        signal,
        search: query || undefined,
        favourite: favouritesOnly || undefined,
        limit: 50,
        sort: "name",
        order: "asc",
      }),
    retry: false,
  });

  const rows = useMemo(() => flowsQ.data?.rows ?? [], [flowsQ.data]);
  // Flow ids already routed by this Campaign — the picker must not offer them again.
  const attached = useMemo(() => {
    const set = new Set<string>();
    for (const row of rows) {
      if (flowCampaignIds(row).includes(campaignId)) set.add(String(row.id));
    }
    return set;
  }, [rows, campaignId]);
  const chosen = rows.filter((row) => selected.includes(String(row.id)) && !attached.has(String(row.id)));

  const attach = useMutation({
    mutationFn: async ({ flows, mode }: { flows: EntityRow[]; mode: "attach" | "copy" }) => {
      let progress = { attached: 0, skipped: 0, flowIds: [] as string[] };
      for (const flow of flows) {
        try {
          if (mode === "copy") {
            await cloneFlow(String(flow.id), campaignId);
            progress = {
              attached: progress.attached + 1,
              skipped: progress.skipped,
              flowIds: [...progress.flowIds, String(flow.id)],
            };
          } else {
            const outcome = await attachFlowToCampaigns(String(flow.id), [campaignId]);
            progress = {
              attached: progress.attached + outcome.attached,
              skipped: progress.skipped + outcome.skipped,
              flowIds: [...progress.flowIds, String(flow.id)],
            };
          }
        } catch (error) {
          return {
            ...progress,
            mode,
            failure: `Could not ${mode === "copy" ? "import" : "attach"} "${String(flow.name ?? flow.id)}": ${safeErrorMessage(error)}`,
          };
        }
      }
      return { ...progress, mode, failure: null };
    },
    onSuccess: async (outcome) => {
      setFailure(outcome.failure);
      setSelected((current) => current.filter((id) => !outcome.flowIds.includes(id)));
      setResult(outcome.flowIds.length ? outcome : null);
      await refreshEntityCache(client, "flows", outcome.flowIds);
      onAttached();
    },
    onError: (error: unknown) => setFailure(safeErrorMessage(error)),
  });

  const requestClose = () => {
    const intent = closeIntent(attach.isPending, chosen.length > 0);
    if (intent === "ignore") return;
    if (intent === "confirm") {
      setConfirmDiscard(true);
      return;
    }
    onClose();
  };

  return (
    <Modal
      title="Attach Flow"
      onClose={requestClose}
      closeDisabled={attach.isPending}
      footer={
        <div className="flex flex-wrap items-center gap-2">
          <span className="mr-auto text-sm text-[var(--tc-muted)]">{chosen.length} selected</span>
          <Button type="button" variant="default" onClick={requestClose} disabled={attach.isPending}>
            {result ? "Done" : "Cancel"}
          </Button>
          <Button
            type="button"
            variant="default"
            data-testid="flow-import-copy-submit"
            disabled={chosen.length === 0 || attach.isPending}
            onClick={() => {
              setResult(null);
              setFailure(null);
              attach.mutate({ flows: chosen, mode: "copy" });
            }}
          >
            {attach.isPending ? "Importing…" : "Import as copy"}
          </Button>
          <Button
            type="button"
            data-testid="flow-attach-submit"
            disabled={chosen.length === 0 || attach.isPending}
            onClick={() => {
              setResult(null);
              setFailure(null);
              attach.mutate({ flows: chosen, mode: "attach" });
            }}
          >
            {attach.isPending ? "Attaching…" : "Attach selected"}
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        <p className="text-sm text-[var(--tc-muted)]">
          Shared Flows can be routed by several Campaigns. Attaching one links the same Flow to {campaignName}; editing
          it afterwards changes every Campaign that uses it.
        </p>
        <form
          className="flex items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            setQuery(search.trim());
            setSelected([]);
          }}
        >
          <TextInput
            label="Search Flows"
            size="xs"
            className="flex-1"
            value={search}
            onChange={(event) => setSearch(event.currentTarget.value)}
            placeholder="Name or Offer"
            disabled={attach.isPending}
          />
          <Checkbox
            label="Favourites only"
            size="sm"
            className="pb-1.5"
            checked={favouritesOnly}
            onChange={(event) => {
              setFavouritesOnly(event.currentTarget.checked);
              setSelected([]);
            }}
            disabled={attach.isPending}
          />
          <Button type="submit" variant="default" disabled={attach.isPending}>
            Search
          </Button>
        </form>

        {flowsQ.isPending ? (
          <p role="status" className="text-sm text-[var(--tc-muted)]">
            Loading Flows…
          </p>
        ) : flowsQ.isError ? (
          <div role="alert" className="text-sm text-[var(--tc-danger)]">
            <p>{flowsQ.error.message}</p>
            <Button type="button" variant="default" className="mt-2" onClick={() => void flowsQ.refetch()}>
              Retry Flows
            </Button>
          </div>
        ) : rows.length === 0 ? (
          <p className="text-sm text-[var(--tc-muted)]">
            {query ? "No Flows match this search." : "No Flows yet. Create one from the Campaign panel."}
          </p>
        ) : (
          <TcDataTable
            rows={rows}
            getKey={(row) => String(row.id)}
            emptyText="No Flows yet."
            maxHeight="20rem"
            testId="flow-attach-table"
            columns={[
              {
                accessor: "select",
                title: "",
                width: 40,
                render: (row) => {
                  const id = String(row.id);
                  const isAttached = attached.has(id);
                  return (
                    <Checkbox
                      size="sm"
                      aria-label={`Select ${String(row.name ?? id)}`}
                      data-testid={`flow-attach-select-${id}`}
                      checked={selected.includes(id)}
                      disabled={isAttached || attach.isPending}
                      onChange={() =>
                        setSelected((current) =>
                          current.includes(id) ? current.filter((v) => v !== id) : [...current, id],
                        )
                      }
                    />
                  );
                },
              },
              {
                accessor: "name",
                title: "Name",
                render: (row) => String(row.name ?? row.id),
              },
              {
                accessor: "offer_id",
                title: "Offer",
                render: (row) => (row.offer_id == null ? "—" : String(row.offer_id)),
              },
              {
                accessor: "campaigns",
                title: "Campaigns",
                render: (row) => {
                  const id = String(row.id);
                  return attached.has(id) ? "Attached" : flowCampaignIds(row).length;
                },
              },
            ]}
          />
        )}

        {result && (
          <p role="status" className="text-sm" data-testid="flow-attach-result">
            Attached {result.attached} Flow{result.attached === 1 ? "" : "s"}
            {result.skipped > 0 && ` · ${result.skipped} already attached`}.
          </p>
        )}
        {failure && (
          <p role="alert" className="text-sm text-[var(--tc-danger)]" data-testid="flow-attach-error">
            {failure}
          </p>
        )}
      </div>
      <ConfirmDialog
        open={confirmDiscard}
        title="Discard selected flows?"
        message={`${chosen.length} selected Flow${chosen.length === 1 ? "" : "s"} will not be attached. Close without attaching them?`}
        confirmLabel="Discard"
        cancelLabel="Keep editing"
        tone="danger"
        onCancel={() => setConfirmDiscard(false)}
        onConfirm={() => {
          setConfirmDiscard(false);
          onClose();
        }}
      />
    </Modal>
  );
}
