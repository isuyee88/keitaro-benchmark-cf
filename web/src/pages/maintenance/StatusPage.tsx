/**
 * @module web/src/pages/maintenance/StatusPage
 * Main-workspace Maintenance → Status page (#1651 PR-3).
 */
import { useTranslation } from "react-i18next";

import PageHeader from "../../components/PageHeader";
import { StatusPanelContent } from "../../components/StatusModal";

export default function StatusPage() {
  const { t } = useTranslation();
  return (
    <section className="space-y-4">
      <PageHeader title={t("shell.nav.Status")} />
      <StatusPanelContent />
    </section>
  );
}
