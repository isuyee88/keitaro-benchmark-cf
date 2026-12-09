## 背景

#1148 迭代循环「页面风格/交互统一化」续：Settings → Geo & IP DBs 的数据库目录仍是写死的 `<table class="tc-table">`，是 Settings 里最后一处未走共享 Mantine 表格原语的列表表。本次将其归一化到全仓统一的 `TcDataTable` 原语，并补齐原语缺失的「行级 DOM 属性透传」。

## 改动

- **`web/src/components/TcDataTable.tsx`**：新增可选 `getRowAttributes`，透传到 mantine-datatable `customRowAttributes`（落在 `<tr>` 上），使各页能把 `data-testid` 挂在整行（e2e 需要整行可达，如 `ipdb-row-<id>`）。
- **`web/src/pages/settings/GeoDbs.tsx`**：删除手写 `<table class="tc-table">`，改为 `<TcDataTable>`；用归一化 `GeoDbRow` 统一承载 Cloudflare 能力行 + 按源目录行（状态/类型/更新时间/大小/记录数/更新动作全部保留）。复用原列标题与列宽（130/150/170/90/100/120），全表获得统一密度/边框/hover/排序/加载态。
- **`web/src/lib/tc-components.test.ts`**：补 `getRowAttributes` 行级透传单测。

## 兼容性（往返契约 / e2e 保真）

- `data-testid="geo-dbs-table"` 仍在包裹容器上，`ipdb-row-<id>` 现位于 `<tr>`（与原实现一致，整行可达）。
- 列标题 `Name/Status/Type/Updated/Size/Records/Actions` 与各列文本完全不变；Update 按钮的 `Update…/Updating…` 状态与 `{ids:[id]}` 载荷逻辑未动。
- 覆盖：`e2e/geo-ip-dbs.spec.ts`、`e2e/settings.spec.ts`（宽表 >900px 断言由包裹容器宽度继续满足）。

## 验证

- `npx vitest run web/src/lib/tc-components.test.ts`（12 passed，含新增用例）
- `tsc -p tsconfig.web.json --noEmit` → 0 错误
- `eslint` 变更文件 → 0；`prettier --write` → unchanged
- `vite build` → ✓ built
- 全量矩阵（lint/typecheck/unit/e2e/cloudflare）由 GitHub Actions `ci.yml` 在 PR 上执行