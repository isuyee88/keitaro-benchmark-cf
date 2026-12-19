/**
 * @module web/src/components/entity-list/useEntityUrlAndGuards
 * Session/permission guards and URL-synced filter/pagination controls for MantineEntityList.
 */
import { useCallback, useDeferredValue, useEffect, useMemo, useRef } from "react";
import { useSearchParams } from "react-router";

import { type DateRangeValue } from "../../components/DateRange";
import { customRangeFromQueryValues } from "../../lib/calendar";
import { parseCampaignListState, writeCampaignListState, type CampaignListState } from "../../lib/campaign-list-state";
import type { EntityName } from "../../lib/entities";
import { ENTITY_UI } from "../../lib/entity-ui";
import { presetRange } from "../../lib/report";
import { canRead, canWrite, sessionIdentity, useMe } from "../../lib/use-me";

import { PAGE_SIZE_OPTIONS } from "./types";
import { useSyncedFlag, useSyncedNumberField, useSyncedSearchField } from "./useEntitySyncHooks";

/**
 * Provides role/permission flags and session identity assertions for entity operations.
 */
export function useEntitySessionGuards(name: EntityName) {
  const { me: sessionMe, loaded: meLoaded } = useMe();
  const writable = meLoaded && canWrite(sessionMe, name);
  const offersReadable = name !== "offers" || (meLoaded && canRead(sessionMe, "offers"));
  const offersIdentity = name === "offers" ? sessionIdentity() : undefined;
  const campaignsIdentity = name === "campaigns" ? sessionIdentity() : undefined;
  const listIdentity = offersIdentity ?? campaignsIdentity;

  const assertOfferReadSession = useCallback(() => {
    if (name === "offers" && (!offersReadable || offersIdentity !== sessionIdentity())) {
      throw new Error("offers read permission required");
    }
  }, [name, offersReadable, offersIdentity]);

  const assertCampaignReadSession = useCallback(() => {
    if (name === "campaigns" && campaignsIdentity !== sessionIdentity()) {
      throw new Error("campaign session changed; refresh to continue");
    }
  }, [name, campaignsIdentity]);

  const assertListSession = useCallback(() => {
    assertOfferReadSession();
    assertCampaignReadSession();
  }, [assertOfferReadSession, assertCampaignReadSession]);

  const assertOfferWriteSession = useCallback(() => {
    assertOfferReadSession();
    if (name === "offers" && !writable) throw new Error("offers write permission required");
  }, [assertOfferReadSession, name, writable]);

  return {
    writable,
    offersReadable,
    offersIdentity,
    campaignsIdentity,
    listIdentity,
    assertOfferReadSession,
    assertCampaignReadSession,
    assertListSession,
    assertOfferWriteSession,
  };
}

/**
 * Syncs entity list search, pagination, toggles, and date range state with URL search params.
 */
export function useEntityUrlControls(name: EntityName, sortableKeys: Set<string>) {
  const ui = ENTITY_UI[name];
  const [params, setParams] = useSearchParams();
  const defaultPageSize = ui.defaultPageSize ?? 25;
  const parseOptions = useMemo(() => {
    const states = ui.filters.find((filter) => filter.key === "state")?.options ?? [];
    return { sorts: sortableKeys, sizes: PAGE_SIZE_OPTIONS, states, defaultPageSize };
  }, [sortableKeys, ui.filters, defaultPageSize]);

  const urlState = useMemo(() => parseCampaignListState(params, parseOptions), [params, parseOptions]);
  const [search, writeSearch] = useSyncedSearchField(urlState.q);
  const deferredSearch = useDeferredValue(search);
  const [page, writePage] = useSyncedNumberField(urlState.page);
  const [withClicks, writeWithClicks] = useSyncedFlag(urlState.clicks === "1");
  const [favouriteOnly, writeFavouriteOnly] = useSyncedFlag(urlState.favourite === "1");

  const dateValue = useMemo<DateRangeValue>(() => {
    const custom = customRangeFromQueryValues(urlState.since, urlState.until);
    return custom ? { kind: "custom", range: custom } : { kind: "preset", key: presetRange(urlState.range) ?? "24h" };
  }, [urlState.since, urlState.until, urlState.range]);

  const pendingSearchRef = useRef<string | null>(null);
  const writeListState = useCallback(
    (patch: Partial<CampaignListState>, options: { replace?: boolean } = {}) => {
      const live = new URLSearchParams(window.location.search);
      const pending = pendingSearchRef.current;
      const current = pending !== null && pending !== live.toString() ? new URLSearchParams(pending) : live;
      const next = writeCampaignListState(
        current,
        { ...parseCampaignListState(current, parseOptions), ...patch },
        { defaultSize: defaultPageSize },
      );
      if (typeof patch.page === "number") writePage(patch.page);
      if (next.toString() === current.toString()) return;
      pendingSearchRef.current = next.toString();
      setParams(next, { replace: options.replace ?? false });
    },
    [parseOptions, defaultPageSize, setParams, writePage],
  );

  useEffect(() => {
    pendingSearchRef.current = null;
  }, [params]);

  useEffect(() => {
    if (new URLSearchParams(window.location.search).toString() !== params.toString()) return;
    const canonical = writeCampaignListState(params, urlState, { defaultSize: defaultPageSize });
    if (canonical.toString() === params.toString()) return;
    setParams(canonical, { replace: true });
  }, [params, urlState, defaultPageSize, setParams]);

  return {
    urlState,
    search,
    writeSearch,
    deferredSearch,
    page,
    withClicks,
    writeWithClicks,
    favouriteOnly,
    writeFavouriteOnly,
    dateValue,
    writeListState,
  };
}
