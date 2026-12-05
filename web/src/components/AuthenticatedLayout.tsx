import { lazy, Suspense } from "react";

import AppShell from "./AppShell";
import RequireAuth from "./RequireAuth";
import { HelpProvider } from "./HelpPanel";

const TcMantineProvider = lazy(() => import("./TcMantineProvider"));

export default function AuthenticatedLayout() {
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
