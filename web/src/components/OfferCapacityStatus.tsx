import { useQuery } from "@tanstack/react-query";
import { apiFetch } from "../lib/api";
import { offerCapacityText, type OfferCapacityState } from "../lib/offer-capacity";
import { sessionIdentity } from "../lib/use-me";

export default function OfferCapacityStatus({
  offerId,
  enabled,
  identity,
}: {
  offerId: string;
  enabled: boolean;
  identity: string;
}) {
  const query = useQuery({
    queryKey: ["entity", "offers", offerId, "capacity", identity],
    queryFn: () => {
      if (!enabled || identity !== sessionIdentity()) throw new Error("offers read permission required");
      return apiFetch<{ capacity: OfferCapacityState["value"] }>(
        `/api/admin/offers/${encodeURIComponent(offerId)}/capacity`,
      );
    },
    enabled,
    retry: false,
    refetchOnMount: "always",
  });
  const label = !enabled
    ? "Disabled"
    : query.isFetching
      ? "Loading…"
      : query.isError
        ? "Unavailable"
        : offerCapacityText({ status: "available", value: query.data?.capacity });
  return (
    <p role="status" aria-label="Offer capacity" className="mb-4 text-sm text-[var(--tc-text-muted)]">
      Capacity: {label}
    </p>
  );
}
