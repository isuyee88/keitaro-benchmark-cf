import type { ReactElement } from "react";
import { Navigate, useLocation } from "react-router";

import { isAuthenticated } from "../lib/auth";

/** 客户端路由守卫：无 token → /login?next=<当前路径>。服务端仍以 JWT 为准（客户端守卫只负责体验）。 */
export default function RequireAuth({ children }: { children: ReactElement }) {
  const location = useLocation();
  if (!isAuthenticated()) {
    const next = encodeURIComponent(location.pathname + location.search);
    return <Navigate to={`/login?next=${next}`} replace />;
  }
  return children;
}
