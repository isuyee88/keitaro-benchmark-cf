import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";

import App from "./App";
import { queryClient } from "./lib/query";
import "./lib/i18n";
import { ensureLocaleForPrimaryLanguage } from "./lib/i18n";
import "./styles.css";

async function bootstrap(): Promise<void> {
  // 首帧前确保当前语言的语言包就绪（zh-CN 为按需懒加载），避免中文用户闪现回退英文。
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
