import { Link } from "react-router";

// 登录页占位：鉴权里程碑（用户拍板「最后」）启用；当前不接收凭据。
export default function Login() {
  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-4 p-8">
      <h1 className="text-2xl font-semibold tracking-tight">管理员登录</h1>
      <p className="text-sm text-slate-600 dark:text-slate-300">
        鉴权按拍板延后：`POST /api/admin/auth/login` + JWT 与 CRUD 同批交付。
      </p>
      <div className="rounded-xl border border-dashed border-slate-300 p-6 text-sm text-slate-400 dark:border-slate-700">
        登录表单待鉴权里程碑接入。
      </div>
      <Link className="text-sm font-medium text-blue-600 hover:underline dark:text-blue-400" to="/">
        返回 Dashboard
      </Link>
    </main>
  );
}
