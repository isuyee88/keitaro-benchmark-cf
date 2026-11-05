// Users.tsx —— M6.4 Users 列表。
// 后端仍是单管理员（F6）：只展示当前 JWT 主体；Create/Manage 不伪造多用户能力。
import { useQuery } from "@tanstack/react-query";

import { fetchMe } from "../lib/session";

export default function Users() {
  const me = useQuery({ queryKey: ["me"], queryFn: fetchMe, retry: false });

  return (
    <section data-testid="users-page">
      <h1 className="page-title">Users</h1>

      <button
        type="button"
        className="tc-btn tc-btn-primary mt-2"
        disabled
        title="Multi-user accounts and roles are not implemented (F6, issue #5)"
        data-testid="user-create"
      >
        Create
      </button>

      {me.error && (
        <p role="alert" className="mt-3 text-sm text-[var(--tc-neg)]">
          Load failed: {(me.error as Error).message}
        </p>
      )}

      <div className="mt-3 overflow-x-auto border-y border-[var(--tc-border)]">
        <table className="tc-table" data-testid="users-table">
          <thead>
            <tr>
              <th>Username</th>
              <th>Role</th>
              <th>Language</th>
              <th>Time zone</th>
              <th>API keys</th>
            </tr>
          </thead>
          <tbody>
            {me.isLoading && (
              <tr>
                <td colSpan={5}>Loading…</td>
              </tr>
            )}
            {me.data && (
              <tr>
                <td className="text-[var(--tc-link)]">{me.data.sub}</td>
                <td>Administrator</td>
                <td>English</td>
                <td>UTC</td>
                <td>
                  <button
                    type="button"
                    className="tc-link"
                    disabled
                    title="Admin API keys are not implemented (F6)"
                  >
                    Manage
                  </button>
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <p className="mt-4 text-xs text-[var(--tc-text-muted)]">
        Single-administrator deployment: credentials come from Worker secrets, and role/campaign ACL/API keys are not
        implemented yet (F6, issue #5). Create, delete and per-user language/time zone are therefore disabled.
      </p>
    </section>
  );
}
