import { RouterProvider } from "react-router";

import { router } from "./router";

// #680：单次注册会话静默续期（模块加载即挂，页面/焦点/可见性触发）。
import { installSessionRenewer } from "./lib/session-renewer";
installSessionRenewer();

export default function App() {
  return <RouterProvider router={router} />;
}
