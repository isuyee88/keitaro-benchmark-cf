# keitaro-benchmark-cf

对表 Keitaro，部署在 Cloudflare 的流量跟踪系统（benchmark 对标版）。

> 目标：不以"更大"而以"更深"切入——复刻 Keitaro 的页面布局/功能/交互，并在 Cloudflare 原子原语（AE/D1/DO/KV/Workers Static Assets）上落地最快响应、最低成本、稳定安全的单栈实现。

## 目录

- `docs/cloudflare-architecture-research.md` —— Cloudflare 架构研究报告（AE 点击热路径 / D1 转化物化 / 双查询面 / DO 去重 / 单 Worker 托管）
- `docs/keitaro-recon-settings.md` —— Keitaro Demo 后台逐页走查记录（页面/TAB/弹窗布局与功能）
- `docs/industry-benchmark.md` —— 行业核心指标对标（流量跟踪平台现状 / Web Vitals / CF 全球网络延迟 / 平台预期）
- `ops/scripts/dev/setup-mcp.mjs` —— 烘焙 CF MCP 字面 token（规避 GUI env 展开失效 → 401）
- `keitaro-shots/` —— recon 截图（gitignored）

## 当前状态（2026-11-04）

- **M1–M5 已交付**：骨架、点击热路径、`p.isuyee.com` 生产部署、转化闭环、AE→D1 小时汇总。
- **M6.0 参考冻结完成**（§2.3 六态/存量编辑态证据延至 M6.5）；**M6.1–M6.4 已交付（各线部分对齐）**：全局壳、报表线、对象线、设置/维护/用户/集成。
- **M6.0b 业务闭环未交付**：29 个 open Issue（其中 6 个 P0）跟踪 F1–F7 残余；F3/F5 代码已落地、云端冒烟待部署（#11/#12），状态截至 main `9c8b76c`，见 Milestone `M6.0b 业务闭环`。
- **M6.5 已立项（#13），验收产物未开始**：按 `docs/m6-ui-parity-brief.md` §11 的 PA-1~PA-11 清零并验收。

工作项以 GitHub **Issues + Milestones** 为唯一事实源，Project 只做视图：

- Milestones：`M6.0b 业务闭环`、`M6.5 清零与验收`、`Backlog`
- Project：`keitaro-benchmark-cf Delivery` — https://github.com/users/isuyee88/projects/4
- Issue 约定与模板：见 `docs/github-workflow.md`
- 现状与对齐计划：`docs/platform-capability-parity-plan-2026-11-12.md`（取代旧 business/ui gap 底稿）；历史卡片：`docs/parity/cards/`

> 本仓库与旧 `cftracking` 完全独立，不复用其代码/债务。