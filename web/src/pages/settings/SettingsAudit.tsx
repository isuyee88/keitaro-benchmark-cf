// SettingsAudit.tsx —— Settings → Audit（#613）：最近 25 条设置变更只读视图。
// 数据来自服务端 view 投影（白名单顶层字段名、无值）；读失败展示错误 + Retry，绝不伪装空列表。
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Button, Table } from "@mantine/core";

import { fetchSettingsAudit, type SettingsAuditEntry } from "../../lib/settings";
import { formatSettingsError } from "../../lib/settings-retry";
import { SettingsShell } from "./SettingsShell";

function fmtTime(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
}

/** #1148：审计只读列表用共享 Mantine Table（替代手写 ul），testid/文案与 e2e 契约不变。 */
function AuditRows({ rows }: { rows: SettingsAuditEntry[] }) {
  return (
    <div className="overflow-x-auto">
      <Table data-testid="settings-audit-list" horizontalSpacing="sm">
        <Table.Thead>
          <Table.Tr>
            <Table.Th>Time</Table.Th>
            <Table.Th>Field</Table.Th>
            <Table.Th>Actor</Table.Th>
            <Table.Th />
            <Table.Th>Changed fields</Table.Th>
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {rows.map((r) => (
            <Table.Tr key={r.id}>
              <Table.Td className="whitespace-nowrap text-[var(--tc-muted)]">{fmtTime(r.changedAt)}</Table.Td>
              <Table.Td className="font-medium">{r.key}</Table.Td>
              <Table.Td>{r.actor}</Table.Td>
              <Table.Td>
                {r.firstSave && <span className="rounded bg-[var(--tc-active)] px-1.5 py-0.5 text-xs">First save</span>}
              </Table.Td>
              <Table.Td className="text-[var(--tc-muted)]">
                {r.changedFields.length > 0 ? r.changedFields.join(", ") : "—"}
              </Table.Td>
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
    </div>
  );
}

export default function SettingsAudit() {
  const qc = useQueryClient();
  const [retryTick, setRetryTick] = useState(0);
  // #613 P1（同标签身份切换缓存隔离，security 复核确认）：本审计读沿用全局 QueryClient，
  // 登出→无 settings:read 成员登录后不得复用前管理员的缓存身份标记（actor/时间/key/字段名/firstSave）。
  // - gcTime:0：组件卸载后缓存随即回收，跨 session 不残留；
  // - staleTime:0：重挂载必重新拉取，避免“旧数据闪现”；
  // - AbortSignal 送达 fetch：卸载即取消在途请求，不让旧身份响应落回缓存/DOM。
  // 值投影本就不含值；服务端 requireAdmin 仍唯一鉴权边界（无 settings 权限 → 403）。
  const q = useQuery({
    queryKey: ["settings", "audit", retryTick],
    queryFn: ({ signal }) => fetchSettingsAudit(25, signal),
    retry: false,
    gcTime: 0,
    staleTime: 0,
  });
  // 卸载清在途：任何在途 audit 请求不得跨身份切换残留。
  useEffect(
    () => () => {
      void qc.cancelQueries({ queryKey: ["settings", "audit"], exact: false });
    },
    [qc],
  );

  if (q.isLoading) {
    return (
      <SettingsShell title="Settings audit">
        <p className="text-sm text-[var(--tc-muted)]">Loading…</p>
      </SettingsShell>
    );
  }

  if (q.error || !q.data) {
    return (
      <SettingsShell title="Settings audit">
        <p role="alert" className="text-sm text-[var(--tc-neg)]">
          {q.error ? formatSettingsError(q.error) : "Failed to load settings audit."}
        </p>
        <div className="mt-3">
          <Button variant="default" onClick={() => setRetryTick((n) => n + 1)}>
            Retry
          </Button>
        </div>
      </SettingsShell>
    );
  }

  const rows = q.data.rows;
  return (
    <SettingsShell title="Settings audit" pageId="audit" wide>
      <p className="mb-4 text-sm text-[var(--tc-muted)]">
        Shows the most recently recorded settings changes (latest 25). Only field names are shown; values are not
        exposed.
      </p>
      {rows.length === 0 ? (
        <p data-testid="settings-audit-empty" className="text-sm text-[var(--tc-muted)]">
          No settings changes recorded yet.
        </p>
      ) : (
        <AuditRows rows={rows} />
      )}
    </SettingsShell>
  );
}
