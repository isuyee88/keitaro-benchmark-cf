import { QueryClient } from "@tanstack/react-query";

// 全局 QueryClient：服务端状态缓存策略集中在此（FE0 起沿用）。
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      staleTime: 30_000,
      refetchOnWindowFocus: false,
    },
  },
});
