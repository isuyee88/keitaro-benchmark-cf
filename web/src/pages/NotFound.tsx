import { Link } from "react-router";

export default function NotFound() {
  return (
    <section className="space-y-3">
      <h1 className="page-title">页面不存在</h1>
      <p className="text-sm text-slate-600 dark:text-slate-300">
        该前端路由未注册，或链接已失效。
      </p>
      <Link className="text-sm font-medium text-blue-600 hover:underline dark:text-blue-400" to="/">
        返回 Dashboard
      </Link>
    </section>
  );
}
