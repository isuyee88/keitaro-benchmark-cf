import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";

import App from "./App";
import { queryClient } from "./lib/query";
import "./lib/i18n";
import { ensureLocaleForPrimaryLanguage } from "./lib/i18n";
import { hydrateEdgeBootstrap } from "./lib/bootstrap";
import "./styles.css";

async function bootstrap(): Promise<void> {
  // 首帧前确保当前语言的语言包就绪（zh-CN 为按需懒加载），避免中文用户闪现回退英文。
  // #1148：首帧前同步消费边缘内联展示配置（时区/币种），保证日志等表格首帧即用时区渲染。
  hydrateEdgeBootstrap();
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
