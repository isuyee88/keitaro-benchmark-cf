# keitaro-benchmark-cf

对表 Keitaro，部署在 Cloudflare 的流量跟踪系统（benchmark 对标版）。

> 目标：不以"更大"而以"更深"切入——复刻 Keitaro 的页面布局/功能/交互，并在 Cloudflare 原子原语（AE/D1/DO/KV/Workers Static Assets）上落地最快响应、最低成本、稳定安全的单栈实现。

## 目录

- `docs/cloudflare-architecture-research.md` —— Cloudflare 架构研究报告（AE 点击热路径 / D1 转化物化 / 双查询面 / DO 去重 / 单 Worker 托管）
- `docs/keitaro-recon-settings.md` —— Keitaro Demo 后台逐页走查记录（页面/TAB/弹窗布局与功能）
- `docs/industry-benchmark.md` —— 行业核心指标对标（流量跟踪平台现状 / Web Vitals / CF 全球网络延迟 / 平台预期）
- `ops/scripts/dev/setup-mcp.mjs` —— 烘焙 CF MCP 字面 token（规避 GUI env 展开失效 → 401）
- `keitaro-shots/` —— recon 截图（gitignored）

## 分级状态

- 阶段 0 · recon（进行中）：Keitaro 后台逐页走查 + 官方文档对齐 + Cloudflare 架构研究
- 阶段 1 · 骨架（未开始）：新仓库脚手架、双体系规划、里程碑链
- 阶段 2 · 构建（未开始）

> 本仓库与旧 `cftracking` 完全独立，不复用其代码/债务。