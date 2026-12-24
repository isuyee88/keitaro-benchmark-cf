/**
 * @module web/src/components/NetworkSyncHub
 * Unified Network Offer & Data Sync container combining the Generic CSV/JSON Connector
 * and the PartnerBoost / Impact API Sync panel into a single tabbed surface (#1871).
 */
import { Tabs } from "@mantine/core";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import NetworkConnectorPanel from "./NetworkConnectorPanel";
import NetworkSyncPanel from "./NetworkSyncPanel";

export default function NetworkSyncHub({ networkId }: { networkId: string }) {
  const { t } = useTranslation();
  const [tab, setTab] = useState<string | null>("connector");

  return (
    <section
      data-testid="network-sync-hub"
      className="rounded-md border border-[var(--tc-border)] bg-[var(--tc-surface)] p-4"
    >
      <Tabs value={tab} onChange={setTab}>
        <Tabs.List className="mb-3">
          <Tabs.Tab value="connector" data-testid="network-sync-tab-connector" className="min-h-[36px]">
            {t("networks.syncHub.connectorTab", { defaultValue: "Feed & Conversion Connector (CSV / JSON)" })}
          </Tabs.Tab>
          <Tabs.Tab value="partner_api" data-testid="network-sync-tab-partner-api" className="min-h-[36px]">
            {t("networks.syncHub.partnerApiTab", { defaultValue: "Partner API Sync (PartnerBoost / Impact)" })}
          </Tabs.Tab>
        </Tabs.List>

        <Tabs.Panel value="connector">
          <NetworkConnectorPanel networkId={networkId} />
        </Tabs.Panel>
        <Tabs.Panel value="partner_api">
          <NetworkSyncPanel networkId={networkId} />
        </Tabs.Panel>
      </Tabs>
    </section>
  );
}
