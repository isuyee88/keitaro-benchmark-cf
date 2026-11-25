import { useEffect, useState, type ReactNode } from "react";
import { MantineProvider } from "@mantine/core";

import "@mantine/core/styles.layer.css";

export function useTcColorScheme(): "light" | "dark" {
  const read = () =>
    (document.documentElement.dataset.theme ?? "").startsWith("dark") ? ("dark" as const) : ("light" as const);
  const [scheme, setScheme] = useState<"light" | "dark">(read);
  useEffect(() => {
    const observer = new MutationObserver(() => setScheme(read()));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => observer.disconnect();
  }, []);
  return scheme;
}

/** Shared Mantine root for every lazy page chunk; keeps the entry bundle free of Mantine core. */
export default function TcMantineProvider({ children }: { children: ReactNode }) {
  const scheme = useTcColorScheme();
  return (
    <MantineProvider
      forceColorScheme={scheme}
      theme={{ fontFamily: "inherit", primaryColor: "blue", defaultRadius: "sm" }}
    >
      {children}
    </MantineProvider>
  );
}
