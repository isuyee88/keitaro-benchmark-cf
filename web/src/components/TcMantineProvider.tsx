import { useEffect, useState, type ReactNode } from "react";
import { MantineProvider, type CSSVariablesResolver } from "@mantine/core";
import { ModalsProvider } from "@mantine/modals";
import { Notifications } from "@mantine/notifications";

import "@mantine/core/styles.layer.css";
import "@mantine/dates/styles.layer.css";
import "@mantine/notifications/styles.layer.css";
import "@mantine/spotlight/styles.layer.css";
import "mantine-datatable/styles.layer.css";
import { MANTINE_THEME } from "../lib/mantine-theme";
import { Z_INDEX } from "../lib/dialog-layer";

type TcThemeState = {
  scheme: "light" | "dark";
  accent: "blue" | "green" | "violet";
};

function readTcThemeState(): TcThemeState {
  if (typeof document === "undefined") return { scheme: "light", accent: "blue" };
  const theme = document.documentElement.dataset.theme ?? "";
  const rawAccent = document.documentElement.dataset.accent;
  const accent = rawAccent === "green" || rawAccent === "violet" ? rawAccent : "blue";
  return {
    scheme: theme.startsWith("dark") ? "dark" : "light",
    accent,
  };
}

export function useTcColorScheme(): "light" | "dark" {
  const [scheme, setScheme] = useState<"light" | "dark">(() => readTcThemeState().scheme);
  useEffect(() => {
    const observer = new MutationObserver(() => setScheme(readTcThemeState().scheme));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => observer.disconnect();
  }, []);
  return scheme;
}

const MANTINE_PRIMARY_BY_ACCENT: Record<TcThemeState["accent"], string> = {
  blue: "blue",
  green: "green",
  violet: "violet",
};

const tcVariablesResolver: CSSVariablesResolver = () => ({
  variables: {
    "--mantine-color-body": "var(--tc-surface)",
    "--mantine-color-text": "var(--tc-text)",
    "--mantine-color-dimmed": "var(--tc-text-muted)",
    // #1543：Mantine 输入占位默认 gray-5（light on surface 仅 ~2.07:1），映射到 AA 弱文字 token。
    "--mantine-color-placeholder": "var(--tc-text-muted)",
    "--mantine-color-anchor": "var(--tc-link)",
    "--mantine-color-default-border": "var(--tc-border-strong)",
    "--mantine-primary-color-filled": "var(--tc-accent)",
    "--mantine-color-red-outline": "var(--tc-neg)",
    "--mantine-color-red-text": "var(--tc-neg)",
  },
  light: {
    "--mantine-color-body": "var(--tc-surface)",
    "--mantine-color-text": "var(--tc-text)",
    "--mantine-color-placeholder": "var(--tc-text-muted)",
    "--mantine-color-default": "var(--tc-surface)",
    "--mantine-color-default-hover": "var(--tc-active)",
    "--mantine-color-default-color": "var(--tc-text)",
    "--mantine-color-default-border": "var(--tc-border-strong)",
  },
  dark: {
    "--mantine-color-body": "var(--tc-surface)",
    "--mantine-color-text": "var(--tc-text)",
    "--mantine-color-placeholder": "var(--tc-text-muted)",
    "--mantine-color-default": "var(--tc-surface-muted)",
    "--mantine-color-default-hover": "var(--tc-active)",
    "--mantine-color-default-color": "var(--tc-text)",
    "--mantine-color-default-border": "var(--tc-border-strong)",
  },
});

/** Shared Mantine root for every lazy page chunk; keeps the entry bundle free of Mantine core. */
export default function TcMantineProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<TcThemeState>(readTcThemeState);
  useEffect(() => {
    const observer = new MutationObserver(() => setState(readTcThemeState()));
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme", "data-accent"],
    });
    return () => observer.disconnect();
  }, []);
  return (
    <MantineProvider
      forceColorScheme={state.scheme}
      cssVariablesResolver={tcVariablesResolver}
      // #718 M-01 的主题/Accent 接线 + #676 的组件 defaultProps 单一真源（MANTINE_THEME）
      // 必须同时生效：spread 基础主题，仅覆盖按 accent 变化的 primaryColor。
      theme={{ ...MANTINE_THEME, primaryColor: MANTINE_PRIMARY_BY_ACCENT[state.accent] }}
    >
      <ModalsProvider>
        <Notifications position="top-right" zIndex={Z_INDEX.toast} />
        {children}
      </ModalsProvider>
    </MantineProvider>
  );
}
