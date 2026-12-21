import { Button, Group, Text } from "@mantine/core";
import { useTranslation } from "react-i18next";

import type { SystemSettings as SystemValue } from "../../lib/settings";
import { SettingsRow, UnitInput } from "./SettingsShell";

const POSTBACK_DELAY_PRESETS = [0, 10, 30, 60, 180] as const;

type NumericTuningKey =
  "s2sRetryBaseSeconds" | "reportCacheTtlSeconds" | "statsCacheTtlSeconds" | "backfillIntervalMinutes";

const NUMERIC_TUNING_FIELDS: ReadonlyArray<{
  key: NumericTuningKey;
  id: string;
  labelKey: string;
  defaultLabel: string;
  hintKey: string;
  defaultHint: string;
  min: number;
  max: number;
  unitKind: "seconds" | "minutes";
}> = [
  {
    key: "s2sRetryBaseSeconds",
    id: "settings-s2s-retry-base",
    labelKey: "settings.system.s2sRetryBase",
    defaultLabel: "S2S outbox retry base delay",
    hintKey: "settings.system.s2sRetryBaseHint",
    defaultHint: "Initial exponential backoff base for failed outbound S2S postbacks (5–300s, default 15s).",
    min: 5,
    max: 300,
    unitKind: "seconds",
  },
  {
    key: "reportCacheTtlSeconds",
    id: "settings-report-cache-ttl",
    labelKey: "settings.system.reportCacheTtl",
    defaultLabel: "Report cache TTL",
    hintKey: "settings.system.reportCacheTtlHint",
    defaultHint: "Edge cache duration for live report queries (10–3600s, default 120s).",
    min: 10,
    max: 3600,
    unitKind: "seconds",
  },
  {
    key: "statsCacheTtlSeconds",
    id: "settings-stats-cache-ttl",
    labelKey: "settings.system.statsCacheTtl",
    defaultLabel: "Stats summary cache TTL",
    hintKey: "settings.system.statsCacheTtlHint",
    defaultHint: "Edge cache duration for overview & summary stats (10–1800s, default 60s).",
    min: 10,
    max: 1800,
    unitKind: "seconds",
  },
  {
    key: "backfillIntervalMinutes",
    id: "settings-backfill-interval",
    labelKey: "settings.system.backfillInterval",
    defaultLabel: "Conversion backfill interval",
    hintKey: "settings.system.backfillIntervalHint",
    defaultHint: "Cron interval for AE-to-D1 dimension backfill (0–60 minutes, default 5m; 0 disables).",
    min: 0,
    max: 60,
    unitKind: "minutes",
  },
];

function PostbackQueueDelayRow({
  value,
  unit,
  onChange,
}: {
  value: number;
  unit: string;
  onChange: (v: number) => void;
}) {
  const { t } = useTranslation();
  return (
    <SettingsRow
      label={t("settings.system.postbackQueueDelay", { defaultValue: "Postback queue ingest delay" })}
      htmlFor="settings-postback-queue-delay"
      hint={t("settings.system.postbackQueueDelayHint", {
        defaultValue:
          "Delay before queued inbound postbacks are processed (0–900s, e.g. 10s, 30s, 60s, 180s). Takes effect without redeployment when POSTBACK_INGEST_MODE=queue.",
      })}
    >
      <div>
        <UnitInput id="settings-postback-queue-delay" value={value} onChange={onChange} unit={unit} min={0} max={900} />
        <Group gap="xs" mt="xs">
          {POSTBACK_DELAY_PRESETS.map((preset) => (
            <Button
              key={preset}
              type="button"
              variant={value === preset ? "filled" : "default"}
              size="xs"
              h={36}
              onClick={() => onChange(preset)}
            >
              {preset}s
            </Button>
          ))}
        </Group>
      </div>
    </SettingsRow>
  );
}

/**
 * Runtime & Queue Tuning subsection inside Settings -> System.
 * Lets operators tune postback queue delay, S2S retry backoff, cache TTLs, and backfill interval without code deploys.
 */
export function RuntimeTuningSection({
  draft,
  set,
}: {
  draft: SystemValue;
  set: <K extends keyof SystemValue>(key: K, value: SystemValue[K]) => void;
}) {
  const { t } = useTranslation();
  const secondsUnit = t("settings.system.unitSeconds", { defaultValue: "seconds" });
  const minutesUnit = t("settings.main.unitMinutes", { defaultValue: "minutes" });

  return (
    <div className="mt-6 border-t border-[var(--tc-border)] pt-5">
      <Text fw={600} size="sm" mb="md">
        {t("settings.system.runtimeTuningTitle", { defaultValue: "Runtime & Queue Tuning" })}
      </Text>

      <PostbackQueueDelayRow
        value={draft.postbackQueueDelaySeconds}
        unit={secondsUnit}
        onChange={(v) => set("postbackQueueDelaySeconds", v)}
      />

      {NUMERIC_TUNING_FIELDS.map((field) => (
        <SettingsRow
          key={field.key}
          label={t(field.labelKey, { defaultValue: field.defaultLabel })}
          htmlFor={field.id}
          hint={t(field.hintKey, { defaultValue: field.defaultHint })}
        >
          <UnitInput
            id={field.id}
            value={draft[field.key]}
            onChange={(v) => set(field.key, v)}
            unit={field.unitKind === "seconds" ? secondsUnit : minutesUnit}
            min={field.min}
            max={field.max}
          />
        </SettingsRow>
      ))}
    </div>
  );
}
