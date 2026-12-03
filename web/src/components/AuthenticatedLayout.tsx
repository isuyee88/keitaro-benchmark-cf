import AppShell from "./AppShell";
import RequireAuth from "./RequireAuth";
import { HelpProvider } from "./HelpPanel";

export default function AuthenticatedLayout() {
  return (
    <HelpProvider>
      <RequireAuth>
        <AppShell />
      </RequireAuth>
    </HelpProvider>
  );
}
