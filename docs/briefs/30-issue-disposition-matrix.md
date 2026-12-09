# 30 个开放 Issue · 终态处理矩阵（2026-12-09）

> 终态四类：IMPLEMENT（实现合入并验收）/ CLOSE（带证据关闭）/ MERGE（并入另一票）/ PROGRAM（放入被跟踪路线图持续累计）。
> 依据见 docs/briefs/issues/（35 份）与 stewardship-ledger。批次：D0→D5（深度）、B0→B3（广度）、U1→U2（UX）；每批一个小 PR、可独立回滚。

## 矩阵
| # | 标题(简) | 终态 | 依据 | 批次/依赖 | 验收 |
|---|---|---|---|---|---|
| 974 | 管理端读放大·消灭全表COUNT | IMPLEMENT | brief 974；P0 | D1（D1索引+聚合重塑） | 管理端 p95/行读前后对比+单测 |
| 976 | 点击热路径零同步 KV/D1 I/O | IMPLEMENT | brief 976；#1033 | D2（承接1033） | TTB/KV读次数前后对比 |
| 977 | 报表查询 5x（rollup优先/SWR） | IMPLEMENT | brief 977 | D3（依赖974） | AE SQL 用额/延迟 -5x |
| 978 | DO 双写改单写+alarm合并 | IMPLEMENT | brief 978 | D4 | DO 写次数 -2x；陈旧 namespace 仅盘点需授权 |
| 1033 | 点击状态分档与零I/O契约 | IMPLEMENT | brief 1033；P0 | D1 起点 | 契约单测+产线分档样本 |
| 1034 | Rollup 新鲜度 SLO | IMPLEMENT | brief 1034 | D3 配套 | >3h 告警与回填证据 |
| 1035 | 成本/性能驾驶舱 | IMPLEMENT | brief 1035（#1036并入） | D5 | 指标面板+预算告警测试 |
| 720 | 性能验收门禁 302 P95<200ms | IMPLEMENT | issue+brief | D0 | CI perf 阈值断言 |
| 1094 | e2e/infra flake 稳定化 | IMPLEMENT | 多数据点；#1100/#1103 模式 | D0 | PR-run 全绿率提升 |
| 980 | 交互下拉化 P0 选项注册表 | IMPLEMENT | brief 980 | B0 | 注册表单测+UI 复用 |
| 985 | 提案表+飞书审批通道 | IMPLEMENT | brief 985；#987依赖 | B1 | 状态机+回调鉴权单测 |
| 987 | 优化引擎 P0（只提案不执行） | IMPLEMENT | brief 987 | B1 | 无自动执行断言+提案表 |
| 988 | Campaign 创建最小闭环 | IMPLEMENT | brief 988 | B1 | 暂停态零投放断言 |
| 989 | AR 外部执行器（不进 Worker） | IMPLEMENT | brief 989 | B2 | 只读探活+幂等 |
| 949 | 外部源只读探活矩阵(8源) | IMPLEMENT | brief 949 | B2 前置 | 每源真实只读探活留痕 |
| 950 | Trillion 成本只读适配器 | IMPLEMENT | brief 950 | B2 | 后台对照误差验收 |
| 951 | AR 成本只读适配器 | IMPLEMENT | brief 951 | B2 | token生命周期+幂等 |
| 928 | 流量源成本自动同步 Connector | IMPLEMENT | brief 928；依赖949/950/951 | B2 | 幂等/重放/对账 |
| 926 | 联盟 Connector 产品化 | IMPLEMENT | brief 926 | B2 主票 | 加密往返+定时同步幂等 |
| 927 | MaxConv 迁移导入器 | IMPLEMENT | brief 927 | B2 | 演练库一致+幂等 |
| 936 | 成本模型 CPV+汇率 | IMPLEMENT | brief 936；依赖928 | B2 | 币种/CPV 边界单测 |
| 952 | 成本口径落点击维度+来源标注 | IMPLEMENT | brief 952 | B2 收尾 | 与后台对账误差验收 |
| 931 | 报表维度扩展 ISP/城市/… | IMPLEMENT | brief 931 | B3（977后） | 新旧口径一致/超限可读错 |
| 935 | 报表发现→动作闭环 | IMPLEMENT | brief 935 | B3 | 信号精/召回+无自动执行 |
| 881 | 十大交互与布局设计理念 | IMPLEMENT | brief+940-audit | U1 | keitaro-shots 对照+布局指标不回退 |
| 874 | Mantine9 官方化迁移 | IMPLEMENT | brief+940-audit | U2 | typecheck+视觉回归+e2e |
| 719 | 架构规范规划（Mantine/Hono/单一入口） | PROGRAM（跟踪） | issue；门禁部分已落地 | 持续 | 规范门禁通过 |
| 753 | 架构评审极限优化 V2（路线图） | PROGRAM（路线图） | 子票=974/976/977/978… | 持续 | 子票完成度累计 |
| 941 | epic 基线+AI 差异化 | PROGRAM（epic） | 子票归并 | 持续 | 子票完成度累计 |
| 670 | 工具链精简（需批准） | PROGRAM（待批） | issue；需授权 | 排期 | 门禁不降级 |

## 执行顺序（每批一个小 PR，可独立验收/回滚）
1. **D0**：#720 性能门禁 + #1094 e2e 稳定化（先立度量）
2. **D1**：#1033 状态分档/零IO契约 → #974 管理端读放大
3. **D2**：#976 热路径零同步（依 D1 契约）
4. **D3**：#977 报表 5x + #1034 rollup SLO
5. **D4**：#978 DO 单写
6. **D5**：#1035 成本/性能驾驶舱
7. **B0**：#980；**B1**：#985/#987/#988；**B2**：#949→#950/#951/#928/#926/#927/#936/#952→#989；**B3**：#931/#935
8. **U1**：#881 设计小修切片；**U2**：#874 Mantine 官方化

## 每条 issue 的交付证据要求
- PR 链接（含单测）+ 合并记录；或带证据的关闭注释；
- 产线/只读验证数字（命中率/P95/行读/AE 用额/探活留痕）；
- 台账更新（docs/briefs/stewardship-ledger-*.md）。

## 进度（2026-12-09 起）
- D0 ✅：#1094 → PR #1104（e2e 冷启动超时）；#720 → PR #1105（阻塞 perf-gate：302 P95<200ms + 缓存命中≥99.5%，稳态 cohort 口径）。都在 CI。
- 下一批：#1033（点击状态分档/零IO契约）→ #974（管理端读放大）。
