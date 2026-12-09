# Task Brief（2026-12-09 · 需求改写版）· 全 issue 终态化 + Cloudflare 模块最佳实践

> 📦 **已归档**：历史快照，保留原文与当时证据，不再维护、不再作为当前事实来源。归档策略与旧→新映射见 [archive/README.md](../README.md)。

> 本文件按 brief 格式重写原始需求，并内嵌「四个元问题」。所有术语/目标以本仓实际能力为准。

## 1. 背景与目标
本仓（keitaro-benchmark-cf，Workers+Hono+D1+KV+DO+AE）已完成一整轮治理：d7/S2S/部署三线闭环，Cache TTL 已环境变量化（#1093），并已把 **Cloudflare 渐进式部署** 落地（#1100-#1103：CF_VERSION_METADATA 版本观测 + versions upload/deploy 受审入口 + v1/v2/v3 三档 TTL 在线 A/B）。
**新需求**：把治理推到终态——(1) **所有开放 issue 都得到处理**（每条明确终态：实现 / 带证据关闭 / 合并指向 / 归入被跟踪程序）；(2) 把 **Cloudflare 各模块最佳实践**（版本、元数据、灰度 A/B、D1、KV、DO、AE、Cache、Rate Limiting、Smart Placement、Workflows/Queues 等）系统性纳入；(3) TTL/参数继续走 Workers 环境变量；(4) 提交→CI→报告自动化不打折；(5) 每个 issue 保持“深度版四元问题”，**更深不是更大**。

## 2. 四个元问题（本任务）
### Q1 顶尖从业者会做哪些用户没要求的事
- 把“处理 issue”定义为**可验证终态**（实现合入或有证据关闭），而不是改状态；
- 先立**度量与基线**再改（命中率/P95/行读/部署质量），把“更深”落到可测指标；
- 把 Cloudflare 版本/元数据/灰度 AB 作为**发布骨架**（多版本 0% 待命→分级放量→即时回滚），而非一次性 deploy；
- 失败优先（rollback/feature flag/证据归档），每个批次可独立回退。
### Q2 最原始材料（不是二手整理）
- Cloudflare 官方文档（Workers Versions/deployments、CF_VERSION_METADATA、Durable Objects、D1 limits、KV limits、AE 布局、Cache API、Rate Limiting、Smart Placement）；
- 本机 wrangler 实测（versions upload/deploy、版本保留 100、百分比分流、keepSecrets）；
- 产线 `/api/health`、点击 AE、D1 查询、Admin Compose; 既有 35 份 issue brief 与治理台账。
### Q3 具体方法与工具
- 受审发布入口（ops/run.mjs + versions-progressive.mjs）；autopilot 交付；agent-inbox/gh 事件与 CI 报告；
- 每次改动：tsc×2 + eslint + prettier + 单测；D1 变更走 expand-only guard；
- 观测：版本投影（requestContext.v/x-cf-version）、d7Zero、cache-hit 持久聚合、S2S log。
### Q4 除你我之外，什么能证明结果正确
- 每条 issue 的**终态证据**（PR 链接/合并记录/证据注释/关闭理由）；
- 产线可复跑探针（docs/verification-probes.md）；
- `docs/issue-master-tracker-2026-12-06.md` 台账；/api/health 版本与 tag。

## 3. Cloudflare 模块最佳实践导入（分模块）
- 版本与元数据（已做：CF_VERSION_METADATA + 版本观测 + 三档 TTL 变体）；扩展：版本 tag 写入点击 AE（按版本 AB 评估已完成 x-cf-version/requestContext.v）。
- 灰度 A/B（已做：versions deploy 受审入口 + 10/30/50/100 实战）；扩展：灰度 gating 规则（错误率/命中率阈值自动晋级或回滚）。
- D1：expand-only 迁移、索引与读放大（#974）、查询预算；KV：TTL/容量与命中（#976）；DO：单写/alarm（#978）、命名空间盘点；AE：永不下沉（抽样），报表 5x（#977）；Cache API/边缘：L0/L1 分层；Rate Limiting：热点保护；Smart Placement：管理端读路径；Workflows/Queues：同步/适配器批处理（#926/#984）。

## 4. 30 个开放 issue 的终态处理矩阵（详见独立矩阵文档）
四类终态：**实现（IMPLEMENT）** / **带证据关闭（CLOSE-FIXED/DUP）** / **合并并入（MERGE）** / **归入被跟踪程序（PROGRAM-DEFER，不关但纳入 roadmap）**。

## 5. 验收标准
- 30/30 issue 有终态（实现合入 或 带证据关闭/合并/程序化）；
- 每个实现项有 PR + 单测 + 产线/只读验证证据；
- 零回退：全仓 lint/typecheck 绿、关键单测绿、产线健康、TTL 三版本仍在线；
- 台账与探针手册更新。