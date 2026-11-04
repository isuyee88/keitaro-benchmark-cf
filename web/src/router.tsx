import { createBrowserRouter } from "react-router";

import AppShell from "./components/AppShell";
import RequireAuth from "./components/RequireAuth";
import Dashboard from "./pages/Dashboard";
import ClickLog from "./pages/ClickLog";
import CreateReport from "./pages/CreateReport";
import Login from "./pages/Login";
import NotFound from "./pages/NotFound";
import Placeholder from "./pages/Placeholder";
import Trends from "./pages/Trends";
import { ENTITY_CONFIGS, type EntityName } from "./lib/entities";

const page = (title: string, note: string) => <Placeholder title={title} note={note} />;

// 7 实体页懒加载：列表/编辑器共用一份表单引擎，单独 chunk，避免撑爆首屏预算（F05）。
const listRoute = (name: EntityName) => ({
  path: name,
  lazy: async () => {
    const { default: EntityList } = await import("./pages/EntityList");
    return { Component: () => <EntityList name={name} /> };
  },
});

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

const entityRoutes = (Object.keys(ENTITY_CONFIGS) as EntityName[]).flatMap((name) => [
  listRoute(name),
  ...editorRoutes(name),
]);

// 路由表对齐 docs/frontend-plan.md §5。FE0–FE3 已完成；FE4 挂 7 实体 CRUD + 登录守卫。
export const router = createBrowserRouter([
  { path: "/login", element: <Login /> },
  {
    path: "/",
    element: (
      <RequireAuth>
        <AppShell />
      </RequireAuth>
    ),
    children: [
      { index: true, element: <Dashboard /> },
      { path: "reports/trends", element: <Trends /> },
      { path: "reports/create", element: <CreateReport /> },
      { path: "reports/clicks", element: <ClickLog /> },
      ...entityRoutes,
      { path: "settings", element: page("Settings", "FE5 最小设置。") },
      { path: "*", element: <NotFound /> },
    ],
  },
]);
