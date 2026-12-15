import { Link } from "react-router";
import { useTranslation } from "react-i18next";

export default function NotFound() {
  const { t } = useTranslation();
  return (
    <section className="space-y-3">
      <h1 className="page-title">{t("notFound.title", "Page not found")}</h1>
      <p className="text-sm text-[var(--tc-muted)]">
        {t("notFound.description", "This route is not registered or the link has expired.")}
      </p>
      <Link className="tc-link text-sm font-medium" to="/">
        {t("notFound.backToDashboard", "Back to Dashboard")}
      </Link>
    </section>
  );
}
