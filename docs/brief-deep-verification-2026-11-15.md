# 简报（重写版）：把 Keitaro 替代平台推进到「可被第三方证明的领先」状态

> 2026-11-15。本文件是对原目标（证据图库剩余事项 → Issue 分组修复 → 部署关闭 → 线上对标 → 领先 Keitaro）的深化重写。深化而不是扩大：不加新页面、不加新功能线，而是把"完成"的定义换掉——从「我们说对齐了」换成「可复核的第三方证据说对齐了」。

## 0. 四问的回答（简报的依据）

### (1) 顶尖从业者会做哪些没被要求的事

| 领域 | 缺省被要求 | 顶尖做法 | 本仓现状 |
| --- | --- | --- | --- |
| 资金完整性 | 功能对齐 | 端到端对账不变量：每笔转化 = 报表聚合 = 导出 = 回传投递，差异可解释；每日 cron 机检 | 分段样本 PASS，无对账任务 |
| 威胁建模 | 无 | STRIDE per 边界（点击入口/postback/admin/KV 缓存），负向测试固化 | security-review 流程在，未做系统性建模 |
| 性能预算 | 无 | 真实流量形状（AE 现有数据）→ click redirect p99 预算 → k6 压测 staging | 无 SLO |
| 故障演练 | 有回滚 | KV 最终一致竞态、D1 主从切换、部署回滚的 game days | 回滚证据已有一次实战 |
| 数据治理 | 无 | PII（IP/UA）留存策略、删除边界、admin 操作审计 | 部分（clicks/clean #148 边界） |
| 成本模型 | 无 | 每百万点击成本 vs Keitaro 自托管 | #304 有 PX7 方向 |
| 合成监控 | 冒烟一次性 | 常驻 synthetic probes（health/key-bindings 每分钟）+ 告警 | deployment-smoke 仅发布时 |
| 变异测试 | 单测绿 | Stryker 对 postback-outbound/offer-config 等资金模块验证测试强度 | 无 |

### (2) 顶尖从业者从哪些原始材料入手（而不是我整理好的材料）

1. **Keitaro 官方文档 + Admin API OpenAPI**（docs.keitaro.io）——语义 oracle。已核实：**Keitaro 核心不开源**（github.com/keitaro/keitaro 404；社区仿品 akm-traffic-tracker 等只能作弱参考）。所以文档+OpenAPI+demo 实例行为是唯一直接权威源。
2. **本仓库自己的原始事实**：git 历史、rollback/drift 归档（.git/local-releases/）、AE/D1 原始数据（真实流量分布）、既有 issue 的验收证据——而不是任何规划文档的转述。
3. **Cloudflare 第一手约束**：官方 limits/pricing/changelog（D1、AE 采样、KV 一致性、DO）—— vendor 文档原文，不是二手总结。
4. **行业标准**：RFC 4180（CSV，已用）、IAB click/measurement 指南（归因口径）、RFC 3339（时间戳）。
5. **真实第三方行为**：MyLead/MaxConv/PropellerAds/OddBytes 实际回调样例（各 ops skill 已有接入能力）——回调的真实形态比文档真实。

### (3) 具体方法与工具

- **属性测试**（fast-check）：时间戳解析、URL 参数、CSV 转义等纯函数用不变量（round-trip、幂等、单调）代替示例断言。
- **契约测试**：Keitaro Admin API OpenAPI → 生成我方对等端点的语义对照用例（可执行，不是文档对照表）。
- **模糊测试**：click 入口畸形 token/参数/sub_id 的 fuzzer（workerd 本地）。
- **变异测试**（StrykerJS）：资金模块（postback-outbound/offer-capacity/offer-config）的测试强度量化。
- **负载形状回放**：从 AE 真实分布采样生成 k6 场景压 staging 形状（不是均匀假流量）。
- **可视化对标升级**：Playwright 截图基线 vs Keitaro demo 同 viewport 同步骤（可执行回归，替代人工逐帧）；差异图入库。
- **对账 cron**：AE↔D1 rollup↔outbox 三方每日差异报告，超阈值告警。
- **ADR/事后复盘**：每次回滚/失败归档（已有）+ 无责复盘条目进 docs。

### (4) 除了你和 AI，还有什么能证明结果正确

1. **真实联盟网络的回调**：MyLead/MaxConv/PropellerAds 任一真实转化回调打进生产 postback 端点——第三方系统按它自己的意志发的请求，独立于双方的实现。
2. **真实投放平台的点击**：PropellerAds 真实 campaign 的一跳，独立时间戳/IP/UA。
3. **Keitaro demo 实例**（行为 oracle，只读）与 docs.keitaro.io/OpenAPI（语义 oracle）。
4. **Cloudflare 平台背书**：version/deployment ID、deployment-smoke 4/4、D1 time travel——平台方记录的事实。
5. **GitHub 记录**：PR/commit status（local/preflight）/merge 历史——第三方托管的对账单。
6. **独立查询通道**：REST 直查 D1/AE（绕开应用代码）的对账结果——已在故障诊断中实证其价值。
7. **真实业务资金流**：运营者用平台跑真实 campaign 赚到的钱——终极证明（Phase C 之后）。

## 1. 重写后的简报

**北极星**：p.isuyee.com 承载真实投放流量；端到端业务链（真实点击→真实转化→真实回传→报表→导出）由第三方证据链证明正确；在延迟、可解释性、成本、CF 原生能力四个维度超越 Keitaro。

**Phase A — 验证基线（先证明"证明系统"本身，不加功能）**
- A1 语义 oracle：抽 docs.keitaro.io + Admin API OpenAPI 的点击/归因/宏/回传核心语义清单（≤30 条），与现实现逐条 diff，产出口径差异表。
- A2 完整性不变量：定义并落地三条机检不变量（转化入账=报表聚合；outbox 状态机封闭；AE 采样聚合 vs D1 rollup 差异有界），每日 cron 对账，破坏即告警。
- A3 STRIDE 威胁模型（4 边界）+ 每威胁至少一条负向测试。
- A4 性能预算：从 AE 真实分布取样 → k6 回放 staging → click redirect p99 预算与实测报告。
- A5 第三方证据链：在任一真实联盟网络完成一笔真实转化回调（ops skills 已有接入），作为外部正确性第一证。

**Phase B — 对标收敛（用 A 的口径当验收，不再用截图当验收）**
- B1 A1 差异表逐条 → 模块分组 → 子代理修复 → 生产验证关闭（现有流水线）。
- B2 既有验收类 Issue（#141 余项/#255/#277/#276 等）按同一证据标准收口。
- B3 视觉/交互回归基线（Playwright vs demo 同 viewport）入库，替代人工逐帧对标。

**Phase C — 领先项（Keitaro 做不到的）**
- C1 AE 驱动的实时流量质量看板；C2 每百万点击成本模型 vs Keitaro 自托管；C3 #303 域名编排 + #304 Bot 影子落地；C4 常驻合成监控 + SLO 看板。

**每项关闭的证据标准（全局）**
生产真实样本 或 第三方回调样本 + 平台证据（version/health）+ 独立 QA 审查 + （资金相关）对账不变量连续 7 天绿。

**完成定义**
全部模块收口 → 一次全系统线上对标（真实边缘/WAF/DO/限流，覆盖原 351 步清单）→ 一页「第三方证据清单」（谁证明了什么、在哪复查）→ 真实投放流量灰度。

## 2. 与现有执行的关系

- 流水线机制（子代理并行+QA+lead 集成发布+stage/发布门禁）全部保留——它们是 A2/A5 的执行器。
- 当前在途：#141 余项等既有队列 → 并入 Phase B2。
- 首个动作建议：A1 语义 oracle 清单（纯分析，可并行派 agent 抽取 OpenAPI 语义）+ A5 真实回调（用户既有平台授权范围内）。

## 3. Phase A/B 执行记录（2026-11-15 当日）

- A1/A2 交付随 PR #345 合并发布（version 3305b6b9）；差异表 30 条（14 一致/15 不一致/1 无法判定）。
- B1 分组 Issue：#346（资金口径，P1）、#347（uniqueness+时区）、#348（S2S 宏/redirect）。
- B 执行：#346 随 PR #349 发布（version 9e9627e4）关闭；#347 Phase 1 + #348 + #141 排序随 PR #350 发布（version 76b751c2）；#141 缺口 B（ConversionLog 服务端排序）随 PR #351 发布（version 7a3260e8/active）关闭 #141。
- **发布归档异常记录**：release 56e90c55（PR #351 内容）本地 context.json 写入 ENOENT（.git/local-upload-confirmations），归档标记 failure，但 Cloudflare 实际部署成功（7a3260e8 active 100%，功能探针 #350/#351 特性均确认，db=1.30.0）。这是「upload 非零退出必须核实云端真实结果」护栏的正例；归档缺口与 ENOENT 根因（疑似 .git 目录并发写入锁）待查，confirm-upload 流程因归档形状不完整不可用——以功能探针 + 平台 deployment 记录作为该版本的证据。
- 环境经验：TUN 直连稳定后，7897 代理双跳成为新抖动源（gh/REST 间歇 EOF）；deploy-retry 护栏（pre-upload 自动重试、upload 不明即停）实测有效。
