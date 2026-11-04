import { createBrowserRouter } from "react-router";

import AppShell from "./components/AppShell";
import Dashboard from "./pages/Dashboard";
import ClickLog from "./pages/ClickLog";
import CreateReport from "./pages/CreateReport";
import Login from "./pages/Login";
import NotFound from "./pages/NotFound";
import Placeholder from "./pages/Placeholder";
import Trends from "./pages/Trends";

const page = (title: string, note: string) => <Placeholder title={title} note={note} />;

// 路由表对齐 docs/frontend-plan.md §5。FE1 全为占位；FE2–FE4 逐页替换。
export const router = createBrowserRouter([
  { path: "/login", element: <Login /> },
  {
    path: "/",
    element: <AppShell />,
    children: [
      { index: true, element: <Dashboard /> },
      { path: "reports/trends", element: <Trends /> },
      { path: "reports/create", element: <CreateReport /> },
      { path: "reports/clicks", element: <ClickLog /> },
      { path: "campaigns", element: page("Campaigns", "FE4 CRUD（与 JWT 同批）。") },
      { path: "campaigns/:id", element: page("Campaign 编辑器", "FE4 列表 → 编辑器。") },
      { path: "flows/:id", element: page("Flow 编辑器", "FE4 归属 campaign 的流量拆分。") },
      { path: "offers", element: page("Offers", "FE4 CRUD（alias → URL 映射）。") },
      { path: "offers/:id", element: page("Offer 编辑器", "FE4 CRUD。") },
      { path: "landings", element: page("Landings", "FE4 CRUD（LP 预渲染 + 别名）。") },
      { path: "landings/:id", element: page("Landing 编辑器", "FE4 CRUD。") },
      { path: "sources", element: page("Sources", "FE4 CRUD（流量源）。") },
      { path: "sources/:id", element: page("Source 编辑器", "FE4 CRUD。") },
      { path: "networks", element: page("Networks", "FE4 CRUD（联盟网络）。") },
      { path: "networks/:id", element: page("Network 编辑器", "FE4 CRUD。") },
      { path: "domains", element: page("Domains", "FE4 CRUD（域连接/默认 campaign）。") },
      { path: "domains/:id", element: page("Domain 编辑器", "FE4 CRUD。") },
      { path: "settings", element: page("Settings", "FE4/FE5 最小设置。") },
      { path: "*", element: <NotFound /> },
    ],
  },
]);
