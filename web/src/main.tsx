import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";

import App from "./App";
import { queryClient } from "./lib/query";
import { reportWebVitals } from "./lib/rum";
import "./lib/i18n";
import { ensureLocaleForPrimaryLanguage } from "./lib/i18n";
import { hydrateEdgeBootstrap } from "./lib/bootstrap";
import "./styles.css";

async function bootstrap(): Promise<void> {
  // #1195：首帧/路由前尽早注册 CWV 埋点（早注册才能捕获到 TTFB/LCP/FCP）。
  reportWebVitals();
  // 首帧前确保当前语言的语言包就绪（zh-CN 为按需懒加载），避免中文用户闪现回退英文。
  // #1148：首帧前同步消费边缘内联展示配置（时区/币种），保证日志等表格首帧即用时区渲染。
  hydrateEdgeBootstrap();
  // #1872：在语言包加载的同时动态预载 Dashboard 路由 chunk，消除首页串行瀑布且零增加首屏入口包体。
  if (typeof window !== "undefined" && window.location.pathname === "/") {
    void import("./pages/Dashboard").catch(() => {});
  }
  await ensureLocaleForPrimaryLanguage();
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <App />
      </QueryClientProvider>
    </StrictMode>,
  );
}

void bootstrap();
