import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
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
  const { t } = useTranslation();
  const tr = (key: string, defaultValue: string, values?: Record<string, unknown>): string =>
    t(key, defaultValue, values ?? {});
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
    ? tr("offerCapacity.disabled", "Disabled")
    : query.isFetching
      ? tr("offerCapacity.loading", "Loading…")
      : query.isError
        ? tr("offerCapacity.unavailable", "Unavailable")
        : offerCapacityText({ status: "available", value: query.data?.capacity }, tr);
  return (
    <p
      role="status"
      aria-label={tr("offerCapacity.aria", "Offer capacity")}
      className="mb-4 text-sm text-[var(--tc-text-muted)]"
    >
      {tr("offerCapacity.prefix", "Capacity: {{label}}", { label })}
    </p>
  );
}
