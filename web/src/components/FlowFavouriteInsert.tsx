/**
 * @module web/src/components/FlowFavouriteInsert
 * Modal catalog picker for cloning a shared favourite Flow template into a Campaign.
 */
import { useCallback, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router";
import { Button, Radio, TextInput } from "@mantine/core";
import Modal from "./Modal";
import TcDataTable from "./TcDataTable";
import {
  favouriteInsertFailure,
  favouriteSchemaLabel,
  insertFavouriteFlow,
  listFavouriteFlows,
  type FavouriteFlowTemplate,
} from "../lib/flow-favourite-insert";
import { refreshEntityCache } from "../lib/entity-cache";
import { closeIntent } from "../lib/dialog-layer";
import { safeErrorMessage } from "../lib/safe-error";

/** Button and modal picker for inserting a shared favourite Flow into a Campaign. */
export default function FlowFavouriteInsert({
  campaignId,
  disabled,
  onShowAllFlows,
}: {
  campaignId: string;
  disabled: boolean;
  onShowAllFlows: () => void;
}) {
  const client = useQueryClient();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<FavouriteFlowTemplate | null>(null);
  const [failure, setFailure] = useState<{ message: string; unknown: boolean } | null>(null);
  // Block a second click synchronously, before React has rendered the pending state.
  const submitting = useRef(false);
  const catalogue = useQuery({
    queryKey: ["entities", "flows", "favourites", "catalog", query, page],
    queryFn: ({ signal }) => listFavouriteFlows(query, page, signal),
    enabled: open && !disabled,
    retry: false,
  });
  const insert = useMutation({
    mutationFn: (sourceId: string) => insertFavouriteFlow(sourceId, campaignId),
    retry: false,
    onSuccess: (result) => {
      setFailure(null);
      setSelected(null);
      onShowAllFlows();
      // The confirmed copy is retained even if a subsequent list refresh fails.
      void refreshEntityCache(client, "flows", [result.row.id]);
      void refreshEntityCache(client, "campaigns", [campaignId]);
    },
    onError: (error) => setFailure(favouriteInsertFailure(error)),
    onSettled: () => {
      submitting.current = false;
    },
  });
  const close = useCallback(() => {
    if (closeIntent(submitting.current || insert.isPending) !== "close") return;
    setOpen(false);
  }, [insert.isPending]);
  const rows = catalogue.data?.rows ?? [];
  const total = catalogue.data?.total ?? 0;
  const pageSize = catalogue.data?.page_size ?? 20;
  const selectedVisible = rows.some((row) => row.id === selected?.id);

  return (
    <>
      <Button
        type="button"
        variant="default"
        disabled={disabled}
        title={disabled ? "Save the campaign first" : undefined}
        onClick={() => {
          insert.reset();
          setOpen(true);
        }}
      >
        Insert favourite
      </Button>
      {open && (
        <Modal
          title="Insert favourite Flow"
          onClose={close}
          closeDisabled={insert.isPending}
          footer={
            insert.data ? (
              <div className="flex justify-end gap-3">
                <Button component={Link} variant="default" to={`/flows/${insert.data.row.id}`} onClick={close}>
                  Open inserted Flow
                </Button>
                <Button type="button" onClick={close}>
                  Done
                </Button>
              </div>
            ) : (
              <div className="flex justify-end gap-2">
                {failure?.unknown && (
                  <Button
                    type="button"
                    variant="default"
                    onClick={() => {
                      onShowAllFlows();
                      void refreshEntityCache(client, "flows");
                      close();
                    }}
                  >
                    Check Campaign flows
                  </Button>
                )}
                <Button type="button" variant="default" onClick={close} disabled={insert.isPending}>
                  Cancel
                </Button>
                <Button
                  type="button"
                  disabled={
                    !selectedVisible ||
                    catalogue.isFetching ||
                    catalogue.isError ||
                    insert.isPending ||
                    failure?.unknown === true
                  }
                  onClick={() => {
                    if (!selected || submitting.current || failure?.unknown) return;
                    submitting.current = true;
                    setFailure(null);
                    insert.mutate(selected.id);
                  }}
                >
                  {insert.isPending ? "Inserting…" : "Insert Flow"}
                </Button>
              </div>
            )
          }
        >
          {insert.data ? (
            <div className="space-y-4">
              <p role="status" className="text-sm">
                Inserted {insert.data.row.name} as an inactive Regular Flow.
                {insert.data.monitoring_tasks_copied > 0 && (
                  <>
                    {" "}
                    {insert.data.monitoring_tasks_copied} monitoring tasks copied and paused. Check them before
                    enabling.
                  </>
                )}
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              <p className="text-sm text-[var(--tc-muted)]">
                Choose a shared favourite from any Campaign. A new inactive Regular Flow is created in this Campaign.
                Monitoring tasks are copied in a paused state.
              </p>
              <form
                className="flex items-end gap-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  if (submitting.current) return;
                  setQuery(search.trim());
                  setPage(1);
                  setSelected(null);
                }}
              >
                <TextInput
                  label="Search favourite flows"
                  size="xs"
                  className="flex-1"
                  value={search}
                  onChange={(event) => setSearch(event.currentTarget.value)}
                  disabled={insert.isPending}
                />
                <Button type="submit" variant="default" disabled={insert.isPending}>
                  Search
                </Button>
              </form>
              {catalogue.isPending ? (
                <p role="status" className="text-sm text-[var(--tc-muted)]">
                  Loading favourite flows…
                </p>
              ) : catalogue.isError ? (
                <div role="alert" className="text-sm text-[var(--tc-danger)]">
                  <p>{safeErrorMessage(catalogue.error, "Could not load favourite flows.")}</p>
                  <Button
                    type="button"
                    variant="default"
                    className="mt-2"
                    onClick={() => void catalogue.refetch()}
                    disabled={insert.isPending}
                  >
                    Retry favourites
                  </Button>
                </div>
              ) : rows.length === 0 ? (
                <p className="text-sm text-[var(--tc-muted)]">
                  {query
                    ? "No favourite flows match this search."
                    : "No shared favourite flows yet. Mark a Flow as favourite to reuse it here."}
                </p>
              ) : (
                <TcDataTable
                  rows={rows}
                  getKey={(row) => row.id}
                  emptyText="No shared favourite flows yet."
                  maxHeight="20rem"
                  columns={[
                    {
                      accessor: "name",
                      title: "Flow",
                      render: (row) => (
                        <Radio
                          size="sm"
                          name="favourite-flow-template"
                          label={row.name}
                          aria-label={`Select ${row.name}`}
                          value={row.id}
                          checked={selected?.id === row.id}
                          onChange={() => setSelected(row)}
                          disabled={insert.isPending}
                        />
                      ),
                    },
                    {
                      accessor: "campaign_name",
                      title: "Source Campaign",
                      render: (row) => (
                        <>
                          {row.campaign_name}
                          <span className="ml-1 text-xs text-[var(--tc-muted)]">#{row.campaign_id}</span>
                        </>
                      ),
                    },
                    {
                      accessor: "schema_mode",
                      title: "Schema",
                      render: (row) => favouriteSchemaLabel(row.schema_mode),
                    },
                  ]}
                />
              )}
              <div className="flex items-center justify-between gap-2 text-sm">
                <span>
                  {total} favourite flows · Page {page} of {Math.max(1, Math.ceil(total / pageSize))}
                </span>
                <div className="flex gap-2">
                  <Button
                    type="button"
                    variant="default"
                    aria-label="Previous page"
                    disabled={page <= 1 || catalogue.isFetching || insert.isPending}
                    onClick={() => {
                      setPage((value) => value - 1);
                      setSelected(null);
                    }}
                  >
                    Previous
                  </Button>
                  <Button
                    type="button"
                    variant="default"
                    aria-label="Next page"
                    disabled={page * pageSize >= total || catalogue.isFetching || insert.isPending}
                    onClick={() => {
                      setPage((value) => value + 1);
                      setSelected(null);
                    }}
                  >
                    Next
                  </Button>
                </div>
              </div>
              {failure && (
                <p role="alert" className="text-sm text-[var(--tc-danger)]">
                  {safeErrorMessage(failure.message, "Could not insert favourite flow.")}
                </p>
              )}
            </div>
          )}
        </Modal>
      )}
    </>
  );
}
