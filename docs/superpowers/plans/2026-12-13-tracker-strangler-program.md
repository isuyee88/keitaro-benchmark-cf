# Tracker Strangler Program（2026-12-13 起）—— 前后端 + 业务模块全面重构实施计划

> 目标：将项目的**前后端**与业务逻辑（**联盟/联盟网络、流量源、Offer、Flow、Campaign、Settings** 等模块）
> 依五条原则全面重构，渐进式部署 CF 版本管理（main 自动部署），每轮计划待办回写本文件与
> `docs/superpowers/plans/2026-12-12-next-gen-evolution-execution-plan.md`。
> 基线证据：`docs/reviews/2026-12-13-tracker-strangler/SUMMARY.md`（评审汇总，独立产出）。

## 0 · 五条不可违反原则（每个模块/每个 PR 的验收）

1. **单一事实源 / 不重复状态**：配置、常量、枚举、字典、错误码、类型定义、字段映射只留一处；
   其余用 getter / resolver / 按需物化视图 / 生成器派生，不复制快照。
2. **端口与适配器 / Repository**：DB、缓存、第三方 SDK、消息只经 port；Controller 不直连 Mapper，核心不认 ORM。
3. **横切关注点集中**：鉴权、脱敏、日志、错误映射、重试、i18n 收敛到框架层/中间件；业务模块只声明依赖与个性化配置，禁止复制粘贴。
4. **Code Canonicality**：同一逻辑只有一份实现；禁止 `_v2/_new/_old/_copy/_legacy` 并行版本、注释掉的代码、长期 shim；原地改，git 是安全网。
5. **契约优先 / 边界转换**：接口与类型先定；DTO/领域/视图模型在边界转换；前端类型由契约生成，不手写第二份；改字段一次穿透 DTO→TS interface→页面→字典/权限。

## 1 · 已完成锚点（进入正式分模块批次前的存量）

- 缓存管理 Wave D（见 `2026-12-12-next-gen-evolution-execution-plan.md` Wave D/D-2）：真 SWR、统一 `CachedReader/TieredCache`、
  `CACHE_L0_*`/`CACHE_TTL` 单源、Flagship **`runtime-tunables`** 运行时调参（cfg-ttl 闭环已证，改 flag ~5-8s 生效免重部署，
  证据 `docs/evidence/2026-12-14-flagship-ttl-closed-loop.json`）。
- Flagship 诚实判定（#1419/#1434/#1436）+ 真实多国实测（`docs/evidence/2026-12-13-clash-multicountry-click.json`）。
- 全仓 lint 门禁余项清理基线：`eslint src` 全量 **41 文件**；已清：campaign-lifecycle、conversion-context、postback(+macros)、
  clicks(pagination + clickDetailQuery + mapClickRows)、simulate、users(+api-keys)、cron(+jobs/hourly)、auth、jwt、flow-bot-ua。

## 2 · 分模块批次（每批 = 一逻辑簇一 PR + 回归 + 回写）

| 批次 | 模块 | 目标/检查点 | 状态 |
|---|---|---|---|
| M-联盟/联盟网络 | `src/modules/**` | 适配器复用统一归一化器；Network postback_url 只作备注；offer_parameters 只用于点击出站；连接器同步走 port | [ ] |
| M-流量源 | `sources/**`、`connector-scheduler` | 流量源成本/Offer 定时同步收敛；s2s 配置走 `sourcePostbackEligible` 单一门槛 | [ ] |
| M-Offer | `offers/**`、`offer-*` | 容量/URL 目标/独立 Offer 守卫单源；参数别名（inbound aliases）**严禁清理**（§7.1） | [ ] |
| M-Flow | `flow-*`、`tracking-readiness` | 配置/运行时/可见性/过滤单源；`flow-config.ts toFlowConfig`(24)、`conversion-log`(90L/27+21) 待清 | [ ] |
| M-Campaign | `campaigns/**`、`campaign-lifecycle` | 激活/发布/容量/可见性守卫单源；`campaign-config.ts buildCampaignConfig`(31) 待清 | [ ] |
| M-Settings | `runtime-settings`、`env-tuning`、`runtime-tunables` | 参数尽可能上收环境变量 + Flagship；env-tuning 只读 getter；FLAG 优先 env 兜底 | [ ] |
| M-契约穿透 | `shared/**` + `web/**` | DTO→TS interface→页面→字典/权限一次穿透；表格/列顺序单源（`TcDataTable`） | [ ] |
| M-全仓门禁清零 | `eslint src` 41 文件基线 | 逐簇清零直至全仓 0 errors 0 warns | [ ] |

## 3 · 每轮流程（写回本文件）

```
① 上一轮待办写入本轮 todo 清单（todo_write）
② 选一个逻辑簇 → 读代码 → 拆解助手（原地改，勿开 _v2/_old）
③ npx prettier --write → eslint <files> =0 → npm run typecheck =0 → 定向 vitest run =0
④ 分支 → PR（--auto-merge）→ 等 ci summary gate → 合入（渐进式部署随 main 自动上线）
⑤ 本文件「状态」列打勾 + 更新 `2026-12-12-next-gen-evolution-execution-plan.md` 对应行
⑥ 涉及业务行为/字段：先报告（替换给用户审），不静默清理
```

## 4 · 待办清单（最新）

- [ ] 收 #1432(users) / #1439(flow-bot-ua) / #1440(writeback192) / #1441(cron) / #1443(lib/clicks) 合并进 main
- [ ] 全仓余项：conversion-log.ts(90L/27+21)、campaign-config.ts buildCampaignConfig(31)、flow-config.ts toFlowConfig(24)、cost-ledger rowFromRecord(21)、cta-token verifyPayload/decrypt(21+) 等 41→0
- [ ] M-联盟/流量源/Offer/Flow/Campaign/Settings/契约穿透 各批次 PR（见 §2）
- [ ] `docs/reviews/2026-12-13-tracker-strangler/SUMMARY.md` 评审汇总（独立评审产出后回填本文件基线）