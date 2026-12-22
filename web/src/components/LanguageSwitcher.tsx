/**
 * @module web/src/components/LanguageSwitcher
 * Locale toggle button switching between English (en-US) and Simplified Chinese (zh-CN).
 */
import { ActionIcon } from "@mantine/core";
import { useTranslation } from "react-i18next";

/**
 * Icon button that toggles the active i18n language between en-US and zh-CN.
 */
export function LanguageSwitcher({ variant = "topbar" }: { variant?: "topbar" | "surface" }) {
  const { i18n } = useTranslation();

  const next = i18n.resolvedLanguage === "en-US" ? "zh-CN" : "en-US";
  const label = next === "zh-CN" ? "切换到中文" : "Switch to English";
  const tone =
    variant === "surface"
      ? "text-[var(--tc-text-muted)] hover:bg-[var(--tc-active)]"
      : "text-[var(--tc-topbar-text)] hover:bg-white/10";

  return (
    <ActionIcon
      type="button"
      variant="subtle"
      size={40}
      onClick={() => void i18n.changeLanguage(next)}
      data-testid="language-switcher"
      style={variant === "topbar" ? { color: "var(--tc-topbar-text)" } : undefined}
      className={`transition-colors ${tone}`}
      aria-label={label}
      title={label}
      lang={next}
    >
      <svg
        aria-hidden="true"
        focusable="false"
        xmlns="http://www.w3.org/2000/svg"
        width="20"
        height="20"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <circle cx="12" cy="12" r="10" />
        <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
        <path d="M2 12h20" />
      </svg>
    </ActionIcon>
  );
}
