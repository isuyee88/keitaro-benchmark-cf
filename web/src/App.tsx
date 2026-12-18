// `react-router/dom` 的 RouterProvider 才会接入 ReactDOM.flushSync；日志页排序切换依赖
// navigate(..., { flushSync: true }) 让 URL 与 React 状态同帧提交（避免旧 handler 覆盖新排序）。
import { RouterProvider } from "react-router/dom";

import { router } from "./router";

// #680：单次注册会话静默续期（模块加载即挂，页面/焦点/可见性触发）。
import { installSessionRenewer } from "./lib/session-renewer";
installSessionRenewer();

export default function App() {
  return <RouterProvider router={router} />;
}
