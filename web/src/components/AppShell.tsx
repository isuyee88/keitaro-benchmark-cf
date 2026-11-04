import { NavLink, Outlet, useNavigate } from "react-router";
import { useQuery } from "@tanstack/react-query";

import { fetchHealth } from "../lib/health";
import { clearToken } from "../lib/auth";

interface NavItem {
  to: string;
  label: string;
  end?: boolean;
}

const NAV_GROUPS: Array<{ title: string; items: NavItem[] }> = [
  { title: "概览", items: [{ to: "/", label: "Dashboard", end: true }] },
  {
    title: "报表",
    items: [
      { to: "/reports/trends", label: "Trends" },
      { to: "/reports/create", label: "Create report" },
      { to: "/reports/clicks", label: "Click log" },
      { to: "/reports/conversions", label: "Conversion log" },
    ],
  },
  {
    title: "对象",
    items: [
      { to: "/campaigns", label: "Campaigns" },
      { to: "/flows", label: "Flows" },
      { to: "/offers", label: "Offers" },
      { to: "/landings", label: "Landings" },
      { to: "/sources", label: "Sources" },
      { to: "/networks", label: "Networks" },
      { to: "/domains", label: "Domains" },
    ],
  },
  { title: "系统", items: [{ to: "/settings", label: "Settings" }] },
];

function HealthBadge() {
  const { data, error, isLoading } = useQuery({ queryKey: ["health"], queryFn: fetchHealth });
  const label = error ? "unreachable" : isLoading ? "checking" : (data?.status ?? "unknown");
  const tone = error
    ? "bg-red-500"
    : isLoading
      ? "bg-amber-500"
      : data?.status === "ok"
        ? "bg-emerald-500"
        : "bg-amber-500";

  return (
    <span className="inline-flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
      <span className={`h-2 w-2 rounded-full ${tone}`} aria-hidden="true" />
      <span data-testid="health-status">{label}</span>
    </span>
  );
}

export default function AppShell() {
  const navigate = useNavigate();
  const logout = () => {
    clearToken();
    navigate("/login", { replace: true });
  };

  return (
    <div className="flex min-h-screen bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      <aside className="hidden w-60 shrink-0 border-r border-slate-200 bg-white p-4 md:block dark:border-slate-800 dark:bg-slate-900">
        <NavLink to="/" className="mb-6 block">
          <span className="block text-sm font-semibold tracking-tight">keitaro-benchmark-cf</span>
          <span className="block text-xs text-slate-500 dark:text-slate-400">
            Cloudflare tracking console
          </span>
        </NavLink>

        <nav className="space-y-5" aria-label="主导航">
          {NAV_GROUPS.map((group) => (
            <section key={group.title}>
              <h2 className="mb-1 px-2 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                {group.title}
              </h2>
              <ul className="space-y-0.5">
                {group.items.map((item) => (
                  <li key={item.to}>
                    <NavLink
                      to={item.to}
                      end={item.end}
                      className={({ isActive }) =>
                        [
                          "block rounded-md px-2 py-1.5 text-sm transition-colors",
                          isActive
                            ? "bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900"
                            : "text-slate-700 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800",
                        ].join(" ")
                      }
                    >
                      {item.label}
                    </NavLink>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </nav>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 items-center justify-between gap-4 border-b border-slate-200 bg-white px-4 dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-center gap-3">
            <span className="text-sm font-medium md:hidden">keitaro-benchmark-cf</span>
            <span className="hidden text-xs text-slate-500 md:inline dark:text-slate-400">
              M3 · 报表与对象管理
            </span>
          </div>
          <div className="flex items-center gap-3">
            <HealthBadge />
            <button
              type="button"
              onClick={logout}
              className="rounded-md border border-slate-300 px-2 py-1 text-xs hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
            >
              退出
            </button>
          </div>
        </header>

        <main className="min-w-0 flex-1 p-6">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
