import { QueryClient } from "@tanstack/react-query";

// 全局 QueryClient：服务端状态缓存策略集中在此（FE0 起沿用）。
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      // PERF1：后台数据 60s 内视为新鲜，减少 AE/D1 重复查询（写操作仍显式 invalidate）。
      staleTime: 60_000,
      refetchOnWindowFocus: false,
    },
  },
});
