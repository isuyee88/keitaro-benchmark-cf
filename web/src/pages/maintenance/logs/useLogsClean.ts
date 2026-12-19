/**
 * @module web/src/pages/maintenance/logs/useLogsClean
 * Clean log modal state, scope eligibility, and mutation logic for Maintenance → Logs.
 */
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { TFunction } from "i18next";

import { apiFetch } from "../../../lib/api";
import { formatDate } from "../../../lib/display-format";
import { CLEAN_SCOPE, TAB_LABEL_KEY, defaultCutoff, type Tab } from "./types";

export function useLogsClean(tab: Tab, t: TFunction) {
  const qc = useQueryClient();
  const [cleanOpen, setCleanOpen] = useState(false);
  const [cutoff, setCutoff] = useState(defaultCutoff);
  const [cleaning, setCleaning] = useState(false);
  const [cleanResult, setCleanResult] = useState<string | null>(null);
  const [cleanError, setCleanError] = useState<string | null>(null);

  const scope = CLEAN_SCOPE[tab];
  const canClean = scope === "system";
  const cleanTitle = !scope
    ? t("maintenance.logs.cleanTitleNoStore", {
        tab: t(TAB_LABEL_KEY[tab]),
        defaultValue: `${tab} has no log store to clean`,
      })
    : canClean
      ? t("maintenance.logs.cleanTitle", { defaultValue: "Delete System log entries older than the chosen date" })
      : scope === "postbacks"
        ? t("maintenance.logs.cleanTitlePostbacks", { defaultValue: "Received conversion history has no clean API" })
        : t("maintenance.logs.cleanTitleTraffic", {
            defaultValue:
              "Traffic log is stored in Analytics Engine and cannot be deleted; it expires by retention only",
          });

  const clean = async () => {
    if (!scope) return;
    setCleaning(true);
    setCleanResult(null);
    setCleanError(null);
    try {
      const before = new Date(`${cutoff}T00:00:00.000Z`).toISOString();
      const res = await apiFetch<{ ok: true; deleted: number }>("/api/admin/logs/clean", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ scope, before }),
      });
      setCleanResult(
        t("maintenance.logs.cleanResult", {
          count: res.deleted,
          date: formatDate(before, { zone: "UTC" }),
          defaultValue: `Deleted ${res.deleted} row(s) older than ${before.slice(0, 10)}.`,
        }),
      );
      setCleanOpen(false);
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["rollup-status"] }),
        qc.invalidateQueries({ queryKey: ["system-admin-logs"] }),
      ]);
    } catch (e) {
      setCleanError(
        t("maintenance.logs.cleanFailed", {
          message: (e as Error).message,
          defaultValue: `Clean failed: ${(e as Error).message}`,
        }),
      );
    } finally {
      setCleaning(false);
    }
  };

  return {
    cleanOpen,
    setCleanOpen,
    cutoff,
    setCutoff,
    cleaning,
    cleanResult,
    cleanError,
    canClean,
    cleanTitle,
    openCleanModal: () => {
      setCleanResult(null);
      setCleanError(null);
      setCutoff(defaultCutoff());
      setCleanOpen(true);
    },
    clean,
  };
}
