## fix(#1187): D1 F1——版本/代次读短 TTL 边缘缓存（补齐与对齐，A/B）

### 结论

本轮交付 **候选 A**（且核实候选 B 已由既有提交闭合）：

- **已闭合**：302 每击热路径的版本 / 代次 / 代际选择器读取均已携带 `CONFIG_SELECTOR_EDGE_TTL_SEC` 短 TTL 边缘缓存——
  - `readLiveConfigVersion`（版本）
  - `readCampaignEpoch` / `readOfferEpoch` / `readLandingEpoch`（campaign / offer / landing 代次）
  - `fetchGenerationFromKv`（ip-reputation 代际指针）
  - 均有 `#1187` / `#P-C2` 注释，未改动。
- **补齐与对齐**：本仓仅剩的两处**裸读**是 `readVersionForInvalidation` 与 `readCampaignEpochAuthoritative`。经对照主线确认：
  这两处是**有意不加**缓存的「权威直读」——仅在失效 / 后台重验（`revalidateL1Selector`）/ 预热（waitUntil / 管理端）路径使用，
  **必须立即看到最新代次**（若吃 KV 边缘缓存，换代会被延迟到边缘 TTL，失效 / 重验形同虚设），且**非 302 每击热路径、无 F1 成本**。
  因此按纪律**不加长缓存**，改为：
  - 在两函数上方补注释，说明「权威直读不缓存」不变量及为何不应像 `readLiveConfigVersion` 那样补 `cacheTtl`。
  - 新增单测**钉死该不变量**：即使配置 `CONFIG_SELECTOR_EDGE_TTL_SEC=30`，失效路径直读版本仍不携带 `cacheTtl`（反例：一旦误加 `{ cacheTtl }` 即红），并附 `readLiveConfigVersion` 携带 `cacheTtl` 的正例对照。

### 变更清单（写集合规：仅 `src/lib/live-config-cache.ts` 及对应测试）

- `src/lib/live-config-cache.ts`：为 `readVersionForInvalidation` / `readCampaignEpochAuthoritative` 补「有意裸读」说明，与 `CONFIG_SELECTOR_EDGE_TTL_SEC` 对齐；不改读逻辑。
- `src/lib/live-config-cache.test.ts`：新增 `#1187 D1 F1 权威直读不携带选择器边缘缓存（有意裸读）`（2 用例，含正例对照）。**先红后绿**：临时给 `readVersionForInvalidation` 加 `{ cacheTtl: 30 }` → 新用例红（`expected length 1, got 2`）；还原 → 全绿。

### 未改热路径 / 302 时序

- 未新增任何热路径同步 I/O；不改 302 时序；未新增 TTL 开关（沿用既有 `CONFIG_SELECTOR_EDGE_TTL_SEC` 真源）。
- 未触碰 `ops/**/*.test.mjs`、web / e2e / migrations / .github。

### 验证

| 命令 | 结果 |
|---|---|
| `npx tsc -p tsconfig.json --noEmit` | exit 0 |
| `npx vitest run src/lib/live-config-cache.test.ts` | 68 passed，exit 0 |
| `npx eslint src/lib/live-config-cache.ts src/lib/live-config-cache.test.ts` | 0 errors（10 条 pre-existing warnings，非本次引入）exit 0 |
| `npx prettier --check ...` | pass |