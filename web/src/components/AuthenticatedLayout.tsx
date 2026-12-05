import { lazy, Suspense, useEffect } from "react";

import AppShell from "./AppShell";
import RequireAuth from "./RequireAuth";
import { HelpProvider } from "./HelpPanel";
import { warmAdminBootstrap } from "../lib/bootstrap";

const TcMantineProvider = lazy(() => import("./TcMantineProvider"));

export default function AuthenticatedLayout() {
  useEffect(() => {
    void warmAdminBootstrap();
  }, []);

  return (
    <Suspense fallback={null}>
      <TcMantineProvider>
        <HelpProvider>
          <RequireAuth>
            <AppShell />
          </RequireAuth>
        </HelpProvider>
      </TcMantineProvider>
    </Suspense>
  );
}
