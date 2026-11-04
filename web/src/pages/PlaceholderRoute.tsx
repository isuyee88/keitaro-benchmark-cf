import { useLocation } from "react-router";

import Placeholder from "./Placeholder";

// M6.1 壳层路由占位：保证参考 IA 的每一级入口可达，页面内容由 M6.2–M6.4 替换。
const TITLES: Record<string, string> = {
  "/reports/exported": "Exported reports",
  "/users": "Users",
  "/integrations": "Integrations",
  "/settings/main": "Main settings",
  "/settings/bots": "Bot lists",
  "/settings/system": "System settings",
  "/settings/privacy": "Privacy settings",
  "/settings/custom-metrics": "Custom metrics",
  "/settings/conversion-types": "Conversion types",
  "/settings/geo-dbs": "Geo DBs",
  "/maintenance/geo-profiles": "Geo profiles",
  "/maintenance/logs": "Logs",
  "/maintenance/archive": "Archive",
};

export default function PlaceholderRoute() {
  const { pathname } = useLocation();
  const title = TITLES[pathname] ?? "页面";
  return <Placeholder title={title} note="该入口已按参考信息架构就位，页面内容在后续里程碑交付。" />;
}
