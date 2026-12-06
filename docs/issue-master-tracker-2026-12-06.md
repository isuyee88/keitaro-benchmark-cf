# 开放 Issue 全量主台账（2026-12-06 基线 origin/main @ afae2584）

> 本台账为 **唯一** issue 分类事实源，替代/收敛此前分散的 tracker。基线 = `origin/main`（afae2584 = PR #1023 合入点，与远端一致，本地已同步）。
> 分类方法论：通读仓库 + 行情证据（源码/迁移/PR/测试）+ 与本项目/联盟营销行业共识对齐。每项给 [状态]、[建议动作]、[证据]。
> 质量铁律：清理不改功能、不降 UX（AGENTS.md 清理硬约束）。关闭须带证据；删除须授权。
**执行通道（已验证）**：Git/GitHub 走 pwsh 宿主（keyring, gh=isuyee88）+ gh-git.mjs（socks5h://127.0.0.1:7897 HTTPS，SSH443 兜底）；真实 node = DSH runtime；交付 = module-deliver.mjs autopilot(PB/auto-merge) → ci.yml 门禁 → deploy.yml 自动部署。

---

## A. 已在 main 交付 → 关闭（带证据）【4】
| # | 主题 | 证据 |
|---|---|---|
| **942** [p0] | 报表时区改全球 IANA 下拉 | r104/r105/r107/r110/r112/r113 六个 tz PR 合入；`web/src/components/TimezoneSelect.tsx`、MainSettings.tsx 绑定 `reportTimezone`+IANA_LIST 校验、calendar.ts 时区感知 |
| **947** [p0] | Q1.1 服务端 IANA+主下拉 | TimezoneSelect + IANA_LIST 校验（MainSettings.tsx:124-133） |
| **948** [p0] | Q1.2 custom 区间时区感知 + URL 兼容 | `web/src/lib/calendar.ts:56` #948 时区感知 + `web/src/lib/display-timezone.ts` store；URL 兼容已随 r110 落地 |
| **930** [p1] | 归因窗口可配置至 90 天 | `src/lib/settings.ts:87` max=129600；`shared/click-attribution.ts` V2 windowMs clamp；`src/lib/click-attribution-window.test.ts` 存在 |

## B. 部分交付 / 需补验收 → 下一批补齐【6】
| # | 主题 | 状态与缺口 |
|---|---|---|
| **933** [p2] | 缓存命中率监控 | `cache-hit-metrics.ts`+`cache-telemetry-ae.ts`+r31-hour-curve 已落地；缺口=阈值告警（依赖 #929）|
| **929** [p1] | 指标告警+通道 | alarm_rules 表(0068)+cron 评估+飞书已落（e358ec4b,r80-r88）；缺口=管理端 CRUD+通知中心已读/跳转/静默(#954) |
| **974** [p0] | 消灭全表 COUNT | r30-s1-indexes 已落地索引；缺口=计数预计算/分页 |
| **976** [p1] | 热路径零同步 I/O | #990/#1016 部分；承接 #664 H2 剩余热路径 D1 读 |
| **664** [p1] | 302 冷击 & Flow cap | H1(容量cap writeback) 已做；H2/H3 由 #976 承接 |
| **954** [p1] | 飞书通知中心已读/跳转/静默 | 并行推进，与 #929 通知中心同写集 |

## C. 权威/架构/流程基线 → 继续驱动【6】
| # | 主题 | 现状 |
|---|---|---|
| **753** | 架构评审 V2 | 三硬指标已落地；代码瘦身未达(#881 收紧) |
| **720** | 性能验收门禁 | 门禁已合；缺线上证据 → 前置 #973(S0) |
| **719** | 架构与规范门禁 | infra 单一入口已落地；前端 Mantine 门禁未完 |
| **881** | 十大交互审查 | Token 分层/Mantine 资产收敛推进中 |
| **874** | Mantine 官方化迁移 | zIndex/lockScroll 部分修复；F1 确认弹窗(#955)/F3 .tc-* 收敛剩 |
| **670** | 发布工具链精简 | 保留主链，评估 verify-issue.mjs 淘汰（补三问证据） |

## D. 待实施新能力 → 按波次分批【约 30】
### D0 P0（先做/最高价值）
- **973** ✅ S0 已重测（证据 `docs/evidence/2026-12-06-cf-baseline-v2.md`）：D1 行读 2,634/击、KV 73/击、DO 45/击 → 5x 目标已定。交付 PR #1028
- **950/951** Trillion / ActiveRevenue 成本只读适配器（W2）
- **949** 外部数据源只读探活（Q2.0）
- **928** 成本自动同步 TrafficSourceConnector（W2）
- **980** 交互下拉化 P0：选项注册表骨架+报表时区/flow 值域
- **935** 报表发现→动作闭环
### D1 P1
- **926/927** 联盟 Connector 产品化 / MaxConv 导入器（W5/W6）
- **952** 成本口径落点击维度+来源标注
- **955** 统一确认弹窗（ConfirmDialog 替换 window.confirm）
- **975** Cron 降频 5x 多触发器
- **983/984** bot ASN 接索引 / sync_jobs 注册表
- **985/986/987/989** 提案表+审批 / zone×conv 物化 / 优化引擎 / AR 外部执行器（自动化系列）
### D2 P2
- **931** 报表维度扩展 | **934** 命令面板 | **936** 成本模型 | **937** CAPI ECT
- **938** EntityEditor/MantineEntityList 拆分 | **940** e2e 选择器契约
- **978** DO 单写（删除需授权） | **979** 边缘注水 | **981/982** 下拉化 P1/P2 | **988** Campaign 闭环


## 进度回填（R2–R6 · lead 已交付，全部阻塞门禁绿后合并）
| 轮 | PR | 交付 |
|---|---|---|
| R2 | #1025 | #973 S0 成本/延迟基线重测（evidence v2，D1 行读 2,634/击） |
| R2 | #1026+#1027 | #976 currentFlow 热路径读通缓存（epoch/version 失效 + 异常兜底回落 D1） |
| R3 | #1028 | #980 共享选项注册表骨架（币种 ISO-4217 / 时区 / 国家 / 回调状态） |
| R4 | #1029 | #981 Settings→Main 币种下拉接注册表 |
| R5 | #1030 | #980 A3 名单 country 接共享 ISO-3166 校验、禁 ZZ/XX |
| R6 | #1031 | #980/#931 维度值域（device/os/browser/ip_class）进注册表 |

## 关键发现（决策与阻塞）
- **#976**：`currentFlow` 已缓存；`landingFor`/`eligible` 依赖 landing/offer 级 active-state，campaign epoch 覆盖不到 → **需 landing 级失效设计，暂缓**。
- **#932**：容量缓存触顶失效已由 `capacity-cache-writeback`（转化后 write-through 覆写 exhausted+新鲜 at）覆盖；TTL 解耦被 #719 用户决策取代。**残留缺口**：跨零点后旧日 `exhausted=true` 缓存窗口内继续误拦（`offer-capacity-cache.ts:27`）→ 需读侧当天比对回源（时区需从 click 穿入热路径，作后续项）。
- **流程铁律（自 #1026 事故起）**：main 未设 branch protection，auto-merge 会绕过门禁。**代码 PR 一律禁用 auto-merge，阻塞门禁全绿后显式合并**。
- 同步基线：`gh-git fetch origin refs/heads/main:refs/remotes/origin/main` 才能刷新 origin/main ref（SSH-443 兜底最稳）。
- e2e/hermetic 与 e2e-ui 为仓库既有 infra 级 flaky（各类改动均失败），非阻塞，勿据此判红。

## E. Epic / 跟踪
- **941** epic：Keitaro 基线 + 自动化/AI 差异化（唯一事实源，承载 D 全部）— 保持 open 至子项收口

---

## 下一轮派发（写集不相交可并行）
1. **关闭 A 组 4 项**（#942/#947/#948/#930，已带证据）。
2. **B1 组**（#973 S0 重测 + #933 阈值告警补 #929 缺口）。
3. **B2 组**（#976/#664 H2 热路径 + #974 计数预计算）。
4. **W2 成本链路**（#949→#950/#951→#928→#952）。
5. **前端收敛**（#955 确认弹窗 → #938 拆分 → #934/#935）。
6. 权威基线（#753/#720/#719/#881/#874）作为总线持续驱动。
