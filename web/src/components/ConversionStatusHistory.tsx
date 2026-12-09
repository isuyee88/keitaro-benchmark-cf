import { useInfiniteQuery } from "@tanstack/react-query";
import { fetchConversionHistory, statusLabel, type ConversionStatusObservation } from "../lib/conversions";
import { fmtDateTime } from "../lib/report";
import { useDisplayTimezone, utcOffsetLabel } from "../lib/display-timezone";

const sources = { postback: "Postback", import: "Import", legacy_writer: "Legacy writer" };
function State({ type, raw }: { type: string | null; raw: string | null }) {
  return (
    <span>
      {type === null ? "No previous observation" : statusLabel(type)}
      {raw !== null && <> (raw: {raw})</>}
    </span>
  );
}
function Observation({ row }: { row: ConversionStatusObservation }) {
  const zoneLabel = utcOffsetLabel(useDisplayTimezone()) ?? "UTC";
  return (
    <li className="border-b border-[var(--tc-border)] py-3 text-sm [overflow-wrap:anywhere]">
      <p>
        <time dateTime={row.observedAt}>
          {fmtDateTime(row.observedAt)} {zoneLabel}
        </time>{" "}
        · {sources[row.source]}
      </p>
      <p>
        <State type={row.fromConversionType} raw={row.fromStatusRaw} /> →{" "}
        <State type={row.toConversionType} raw={row.toStatusRaw} />
      </p>
      <p className="text-xs">
        Status bucket: {row.fromStatus ?? "—"} → {row.toStatus}
      </p>
    </li>
  );
}

export default function ConversionStatusHistory({ conversionId }: { conversionId: number }) {
  const history = useInfiniteQuery({
    queryKey: ["conversion-status-history", conversionId],
    queryFn: ({ pageParam, signal }) => fetchConversionHistory(conversionId, pageParam, signal),
    initialPageParam: undefined as number | undefined,
    getNextPageParam: (page) => page.nextBeforeId ?? undefined,
    retry: false,
    staleTime: 0,
  });
  const rows = history.data?.pages.flatMap((page) => page.rows) ?? [];
  return (
    <section data-testid="conversion-status-history" aria-label="Status history" className="my-5">
      <h3 className="border-b border-[var(--tc-border)] pb-2 text-base font-semibold">Status history</h3>
      <p className="my-2 text-xs">
        Accepted observations, newest first. Times are {utcOffsetLabel(useDisplayTimezone()) ?? "UTC"}. Earlier history
        may be missing from older records or periods when an older writer was active.
      </p>
      {history.isPending && <p role="status">Loading status history…</p>}
      {history.isError && (
        <div>
          <p role="alert">Status history could not be loaded.</p>
          <button
            type="button"
            onClick={() => void (history.isFetchNextPageError ? history.fetchNextPage() : history.refetch())}
          >
            Retry history
          </button>
        </div>
      )}
      {history.isSuccess && rows.length === 0 && <p>No recorded status history.</p>}
      {rows.length > 0 && (
        <ol>
          {rows.map((row) => (
            <Observation key={row.id} row={row} />
          ))}
        </ol>
      )}
      {history.hasNextPage && (
        <button
          type="button"
          className="mt-3 rounded border border-[var(--tc-border)] px-3 py-2 text-sm"
          disabled={history.isFetching}
          onClick={() => void history.fetchNextPage()}
        >
          {history.isFetchingNextPage ? "Loading earlier history…" : "Load earlier history"}
        </button>
      )}
    </section>
  );
}
