import { useEffect } from "react";

import AppShell from "./AppShell";
import RequireAuth from "./RequireAuth";
import TcMantineProvider from "./TcMantineProvider";
import { HelpProvider } from "./HelpPanel";
import { warmAdminBootstrap } from "../lib/bootstrap";

/**
 * Authenticated route shell. `AuthenticatedLayout` is already route-lazy in `router.tsx`,
 * so importing `TcMantineProvider` directly avoids a second serial chunk waterfall and
 * blank `<Suspense fallback={null}>` flash without adding Mantine to the entry bundle (#1872).
 */
export default function AuthenticatedLayout() {
  useEffect(() => {
    void warmAdminBootstrap();
  }, []);

  return (
    <TcMantineProvider>
      <HelpProvider>
        <RequireAuth>
          <AppShell />
        </RequireAuth>
      </HelpProvider>
    </TcMantineProvider>
  );
}
