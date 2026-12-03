import { createBrowserRouter, Navigate } from "react-router";

import RouteErrorBoundary from "./components/RouteErrorBoundary";
import type { EntityName } from "./lib/entities";

// 路由级 lazy 的首次水合兜底：避免 React Router 在入口 chunk 加载期间报
// "No HydrateFallback element provided" 警告（PERF1 E2E 控制台零 warning 门禁）。
const RouteFallback = () => <div className="grid min-h-screen place-items-center text-sm text-slate-500">加载中…</div>;

// 路由级懒加载：首屏只保留壳/登录/守卫；报表与实体页按需下载（PERF1）。
// 深链直访时 React Router 会先取对应 chunk 再渲染，E2E 已覆盖。
const dashboardRoute = {
  index: true,
  lazy: async () => {
    const { default: Component } = await import("./pages/Dashboard");
    return { Component };
  },
};

const trendsRoute = {
  path: "reports/trends",
  lazy: async () => {
    const { default: Component } = await import("./pages/Trends");
    return { Component };
  },
};

// M6.1：参考 IA 的 Trends 是一级入口；保留旧 /reports/trends 兼容深链。
const trendsAliasRoute = { ...trendsRoute, path: "trends" };

const createReportRoute = {
  path: "reports/create",
  lazy: async () => {
    const { default: Component } = await import("./pages/CreateReport");
    return { Component };
  },
};

const clickLogRoute = {
  path: "reports/clicks",
  lazy: async () => {
    const { default: Component } = await import("./pages/ClickLog");
    return { Component };
  },
};

// M4.1：转化明细（D1 conversions），与 Click log 并列。
const conversionLogRoute = {
  path: "reports/conversions",
  lazy: async () => {
    const { default: Component } = await import("./pages/ConversionLog");
    return { Component };
  },
};

const reportExportedRoute = {
  path: "reports/exported",
  lazy: async () => {
    const { default: Component } = await import("./pages/reports/ExportedReports");
    return { Component };
  },
};

const settingsRoute = {
  path: "settings",
  element: <Navigate to="/settings/main" replace />,
};

// M6.4：Settings 二级页 / Maintenance / Users / Integrations。
const settingsSectionRoute = {
  path: "settings/:section",
  lazy: async () => {
    const { default: Component } = await import("./pages/settings/SettingsPage");
    return { Component };
  },
};

const usersRoute = {
  path: "users",
  lazy: async () => {
    const { default: Component } = await import("./pages/Users");
    return { Component };
  },
};

const integrationsRoute = {
  path: "integrations",
  lazy: async () => {
    const { default: Component } = await import("./pages/Integrations");
    return { Component };
  },
};

const integrationDetailRoute = {
  path: "integrations/:slug",
  lazy: async () => {
    const { default: Component } = await import("./pages/IntegrationDetail");
    return { Component };
  },
};

const maintenanceRoute = (section: "geo-profiles" | "logs" | "archive" | "import") => ({
  path: `maintenance/${section}`,
  lazy: async () => {
    const mod =
      section === "geo-profiles"
        ? await import("./pages/maintenance/GeoProfiles")
        : section === "logs"
          ? await import("./pages/maintenance/Logs")
          : section === "import"
            ? await import("./pages/maintenance/ImportConversions")
            : await import("./pages/maintenance/Archive");
    return { Component: mod.default };
  },
});

// 7 实体页懒加载：列表/编辑器共用一份表单引擎，单独 chunk，避免撑爆首屏预算（F05）。
const listRoute = (name: EntityName) => ({
  path: name,
  lazy: async () => {
    const { default: EntityList } = await import("./pages/EntityList");
    return { Component: () => <EntityList name={name} /> };
  },
});

// Campaigns 已迁移到 Mantine；?ui=legacy（或 localStorage campaigns.ui=legacy）回退 ObjectList。
const campaignsRoute = {
  path: "campaigns",
  lazy: async () => {
    const { default: Component } = await import("./pages/CampaignsRoute");
    return { Component };
  },
};

// 迁移期间保留 /campaigns-mantine 深链。
const mantineEntityRoute = (name: EntityName) => ({
  path: name,
  lazy: async () => {
    const { default: Route } = await import("./pages/MantineEntityRoute");
    return { Component: () => <Route name={name} /> };
  },
});

const offersRoute = mantineEntityRoute("offers");
const landingsRoute = mantineEntityRoute("landings");
const sourcesRoute = mantineEntityRoute("sources");
const networksRoute = mantineEntityRoute("networks");
const groupsRoute = mantineEntityRoute("groups");
const domainsRoute = mantineEntityRoute("domains");

const campaignsMantineRoute = {
  path: "campaigns-mantine",
  lazy: async () => {
    const { default: Component } = await import("./pages/CampaignsMantine");
    return { Component };
  },
};

const editorRoutes = (name: EntityName) => [
  {
    path: `${name}/new`,
    lazy: async () => {
      const { default: EntityEditor } = await import("./pages/EntityEditor");
      return { Component: () => <EntityEditor name={name} /> };
    },
  },
  {
    path: `${name}/:id`,
    lazy: async () => {
      const { default: EntityEditor } = await import("./pages/EntityEditor");
      return { Component: () => <EntityEditor name={name} /> };
    },
  },
];

const ALL_ENTITY_NAMES: readonly EntityName[] = [
  "campaigns",
  "offers",
  "flows",
  "landings",
  "sources",
  "networks",
  "groups",
  "domains",
];
const MIGRATED_LISTS = new Set<EntityName>([
  "campaigns",
  "offers",
  "landings",
  "sources",
  "networks",
  "groups",
  "domains",
]);
const entityRoutes = ALL_ENTITY_NAMES.flatMap((name) =>
  MIGRATED_LISTS.has(name) ? editorRoutes(name) : [listRoute(name), ...editorRoutes(name)],
);

// 路由表对齐 docs/frontend-plan.md §5。FE0–FE3 已完成；FE4 挂 7 实体 CRUD + 登录守卫。
export const router = createBrowserRouter([
  {
    path: "/login",
    lazy: async () => {
      const { default: Component } = await import("./pages/Login");
      return { Component };
    },
  },
  {
    path: "/",
    hydrateFallbackElement: <RouteFallback />,
    errorElement: <RouteErrorBoundary />,
    lazy: async () => {
      const { default: Component } = await import("./components/AuthenticatedLayout");
      return { Component };
    },
    children: [
      dashboardRoute,
      trendsRoute,
      trendsAliasRoute,
      createReportRoute,
      clickLogRoute,
      conversionLogRoute,
      reportExportedRoute,
      campaignsRoute,
      offersRoute,
      landingsRoute,
      sourcesRoute,
      networksRoute,
      groupsRoute,
      domainsRoute,
      campaignsMantineRoute,
      usersRoute,
      integrationsRoute,
      integrationDetailRoute,
      settingsSectionRoute,
      maintenanceRoute("geo-profiles"),
      maintenanceRoute("logs"),
      maintenanceRoute("archive"),
      maintenanceRoute("import"),
      ...entityRoutes,
      settingsRoute,
      {
        path: "*",
        lazy: async () => {
          const { default: Component } = await import("./pages/NotFound");
          return { Component };
        },
      },
    ],
  },
]);
