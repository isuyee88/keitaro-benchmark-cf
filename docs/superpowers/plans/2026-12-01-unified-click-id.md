# 统一点击 ID / Sub ID 实施计划（2026-12-01）

> 面向 agentic worker：先读 spec `docs/superpowers/specs/2026-12-01-unified-click-id-design.md` 与本计划。
> 实现已完成的主干在本分支 `feat/unified-click-id-20261201`，本计划同时作为验收与上线清单。

## Goal

点击 ID == 出站 SubID == 回传 clickId 统一为点分两段 ≤32 字符串；回传解析四格式阶梯全在线；
存储零迁移；`CLICK_ID_FORMAT` 开关可回滚。

## Architecture

- `shared/click-id.ts`：统一 ID codec（format/parse/is/resolveClickIdLookupKey/isClickIdIdentity）+
  `newUnifiedClickId(signals, {now, random})` 生成（SHA-256 截断稳定段；时间 9 位 + 随机 10 位 base36）。
- `src/lib/click-id-signals.ts`：request.cf 稳定网络信号 → 确定性规范串。
- 点击热路径：`CLICK_ID_FORMAT=unified` 时 `newUnifiedClickId(stableNetworkSignals(input.cf))`。
- 出站：`emitOutboundSubId` unified 模式返回 clickId 原样（归因照写、waitUntil 延迟）。
- 回传：点击归因键阶梯 统一ID → Crockford26 → UUID → ct3，含 #572 有界重读。
- 校验放宽：`shared/click-attribution.ts`、`shared/progression-contract.ts`。

## 文件清单（已实现）

| 文件 | 动作 |
|---|---|
| `shared/click-id.ts` | 新增：codec + 生成 + 格式注册 |
| `shared/click-id.test.ts` | 新增：codec/生成/注册表 |
| `src/lib/click-id-signals.ts` | 新增：稳定信号规范化 |
| `src/lib/click-id-signals.test.ts` | 新增 |
| `shared/click-attribution.ts` | 修改：clickId 允许 统一 ID ∪ UUID |
| `shared/progression-contract.ts` | 修改：clickId 校验放宽 |
| `src/lib/outbound-subid.ts` | 修改：unified 模式 subid=clickId |
| `src/lib/outbound-subid.test.ts` | 修改：unified 用例 |
| `src/routes/click.ts` | 修改：生成点切换 |
| `src/routes/click.test.ts` | 修改：unified 生成 e2e 用例 |
| `src/routes/postback.ts` | 修改：四格式归因键阶梯 |
| `src/routes/postback.test.ts` | 修改：阶梯 7 用例 |
| `src/types.ts` | 修改：CLICK_ID_FORMAT env |
| `wrangler.jsonc` | 修改：CLICK_ID_FORMAT=uuid（默认关） |
| `docs/superpowers/specs/2026-12-01-unified-click-id-design.md` | 新增：spec |
| `docs/superpowers/plans/2026-12-01-unified-click-id.md` | 新增：本计划 |

## 实现要点（评审自查）

1. 归因键解析顺序必须 统一ID → Crockford → UUID → ct3，且任一格式不误吞其他格式
   （26 位 Crockford 无点、UUID 无点且长度 32/36，统一 ID 第 11 位固定点 → 相互不相交）。
2. `readAttributionWithRecovery` 只对 pending 重读，unavailable 立即 503（保留 #572 语义）。
3. 稳定段缺字段统一空串，同一环境确定性一致；不一样的环境稳定段不同（测试断言）。
4. 统一 ID 大小写不敏感解析；生成恒小写。
5. 随机段密码学随机；同毫秒 1000 击不碰撞（测试）。

## 验收

```bash
cd <worktree>
npx vitest run shared/click-id.test.ts src/lib/click-id-signals.test.ts src/lib/outbound-subid.test.ts \
  src/routes/click.test.ts src/routes/postback.test.ts
npm run typecheck
npm run lint
```

上线（发布负责人，仓库门禁）：
1. PR 合并 → 干净 exact-main → `deploy prod`（先 `CLICK_ID_FORMAT=uuid`：回传阶梯立即生效，
   新点击仍是 UUID，可安全观察）。
2. 用真实点击的 subid 原样回传（GET/POST 均可）→ 200 + 报表归因一致。
3. 观察 `attribution_capture_failed`=0 后，把 wrangler.jsonc `CLICK_ID_FORMAT` 改 `unified` 再发布一次；
   新点击出站 subid = 统一 ID，回传 200。
4. 回滚：`CLICK_ID_FORMAT=uuid` 一行切换（回传阶梯始终在线）。

## 已知边界

- 被拒回传不落库（独立「入站拒绝审计」后续模块）。
- 本次不改 Click API `info.token` / CTA capability token（ct3，内部凭据语义不变）。
- 历史 UUID 点击与统一 ID 点击在 click-attr:v1 分片共存，7 天 TTL 不变。