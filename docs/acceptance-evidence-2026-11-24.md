# 验收证据（2026-11-24）

> 全部为生产 `p.isuyee.com` 实测；测量脚本见 `ops/scripts/dev/` 与 `tmp/`（tmp 为一次性取证，不入库）。
> 生产版本：`1c299195`（树 `582d7cb2`，与 main 一致）。

## 1. 点击 302 延迟（目标 P95 < 300ms）✅

`Server-Timing: worker;dur`，60 样本：

| 指标 | 值 |
|---|---|
| p50 | 95 ms |
| **p95** | **118 ms** |
| p99 | 194 ms |

阶段均值：`unique-batch` 10.7ms、`global-unique` ~6ms、`d1-live-config` ~5ms、容量判定 ~43ms。

修复链：#456（campaign 层按 colo 分片）→ #458（global 层按 colo 分片）→ #459（本地已确定重复则跳过全球层）。
回滚开关：`UNIQUE_SCOPE=global`。

注：部署后首轮测量会因 Worker/DO 冷启动出现 p95 385ms 的离群，稳态复测即恢复；验收以稳态为准。

## 2. Lighthouse（目标各项 ≥ 90）✅

方法：`npx lighthouse <url> --port=9222` 附着**已登录**浏览器（匿名审计会被重定向到 /login，曾被误判为「React 无法挂载」）。

| 页面 | 模式 | Perf | A11y | BP | SEO |
|---|---|---|---|---|---|
| /login | 桌面 | 100 | 100 | 100 | 100 |
| /login | 移动 | 94 | 100 | 100 | 100 |
| /domains（已登录） | 桌面 | 94 | 93 | 100 | 100 |
| /domains（已登录） | 移动 | 91 | 92 | 100 | 100 |

为达成 BP ≥90 的两项修复：客户端 source map（`sourcemapExcludeSources`，2.8MB→0.88MB）；关闭 zone 的 `bot_management.enable_js`（CF 注入脚本触发 deprecated API 审计，用户已批准）。

## 3. 主题切换（auto / light / dark + 图标变化）✅

CDP 实测点击顶栏主题按钮三次并重载：

| 步骤 | localStorage `tc-theme` | `<html data-theme>` | 图标 path |
|---|---|---|---|
| 初始 | (null=auto) | light | `M12 17v4M8 21h8`（显示器） |
| 点击 1 | light | light | 太阳（circle + 8 条光线） |
| 点击 2 | dark | dark | `M20.5 14.5A8.5…`（月亮） |
| 点击 3 | auto | light（系统浅色） | 显示器 |
| 重载后 | auto | light | 显示器 |

结论：三档循环、图标随档位变化、持久化与首帧一致均成立。

## 4. 交互成本基线（点击次数 / 鼠标移动距离）✅ 已建基线

`node ops/scripts/dev/interaction-cost.mjs --cdp http://127.0.0.1:9222 --base https://p.isuyee.com`

| 任务 | 点击 | 移动距离 | 耗时 |
|---|---|---|---|
| Campaigns → Offers | 1 | 545 px | 1167 ms |
| Campaigns → Clicks log（分组导航） | **2** | **1576 px** | 2563 ms |
| Offers → Campaigns | 1 | 592 px | 1273 ms |
| **合计 / 均值** | **4** | **2713 px / 904 px 每任务** | — |

**热点**：报表是分组导航，需先展开再点子项，点击与移动成本约为顶层导航的 3 倍。后续优化方向：报表入口直链化或记住展开态。
「低于行业平均」需在 Keitaro 侧用同一脚本同任务测出对照值后才可断言，当前仅建立我方基线。

## 5. 列表默认列适配 1440 视口 ✅

CDP 1440×900 已登录实测 `scrollWidth - clientWidth`：

| 页面 | 默认列数 | 横向溢出 |
|---|---|---|
| /campaigns | 12 | 0 |
| /offers | 14 | 0 |
| /domains | 10 | 0 |
| /landings | 12 | 0 |

Offers 补齐 Group / Country / Aff. Network，EPC/ROI 默认可见。

## 6. 中英切换（桌面 + 移动双端）✅ 列表层

CDP 实测点击顶栏语言开关：

| 视口 | 切换前 | 切换后 |
|---|---|---|
| 1440×900 | zh：名称 / 新建 | en：Name / Source / Create |
| 390×844 | en：Name / Source / Create | zh：名称 / 新建 |

过程中修掉两个真实缺陷：列表组件未订阅 i18n（切换不重渲染）；`fallbackLng: zh-CN` 且 `ui.*` 仅在 zh-CN（切英文全部回落中文）。
覆盖列头/筛选/Create/Groups/Export/Load more/Actions/搜索占位/help。编辑器表单与 Dashboard/报表文案尚未纳入（#474 保持开放）。

## 7. Bot 强制判定与回放（#446）

- shadow/enforce 两档 + 阈值 + `BOT_ENFORCEMENT=off` kill switch 已上线，**默认 shadow，现网行为不变**。
- 回放工具 `ops/scripts/dev/bot-replay.mjs`（只读）首份报告：样本 16 条已转化点击，阈值 70 → 会判 Bot **0** 条（误杀代理率 0），均分 4.1；阈值 40/25 → 1 条（6.25%）。
- **样本量仅 16 且偏向已转化流量，不能外推为全站误杀率**；正式切 enforce 前需更大样本复核。

## 8. Cloudflare 经济性与可观察性（GraphQL Analytics 实测）

窗口：2026-11-23T00:00:00Z 起约 24h，`scriptName=keitaro-benchmark-cf`。

| 指标 | 实测 | 说明 |
|---|---|---|
| Requests | 3,693 | — |
| **Errors** | **0** | 零错误 |
| Subrequests | 2,951 | **0.80 次/请求**（Free 档上限 50/请求，余量充足） |
| CPU time p50 / p99 | 6.6 ms / 44.8 ms | 计算成本极低 |
| Wall time p50 / p99 | 302.8 ms / 9,060 ms | p99 含冷启动离群 |
| D1 rowsRead / rowsWritten | 137,849 / 3,899 | 读多写少；**37 行/请求**是下一步优化靶子 |

可观察性配置（`wrangler.jsonc`，已生效）：
- `observability.enabled: true`，`redact_query_string: true`（不记录查询串，避免泄露 subid/token）
- logs：`enabled + invocation_logs`，`head_sampling_rate: 1`（全量），`persist: true`
- traces：`enabled`，`head_sampling_rate: 0.1`，`persist: true`
- 点击热路径额外自带 `Server-Timing` 分阶段耗时（本文第 1 节即由此测得）

**结论**：零错误 + 0.8 子请求/请求 + 6.6ms CPU 中位数，说明当前架构在 Free 档内余量充足；D1 读放大（37 行/请求）是明确的经济性优化项，与 #445 的定向缓存失效方向一致。

## 9. 出站 Tracking Link + 宏（#438）✅

生产 CDP 实测：以完整载荷临时启用测试活动 42（验证后已还原 inactive），Campaign 编辑器顶部可复制链接为：

```
https://p.isuyee.com/c/42?cost=cost&src_clid=src_clid&t1=utm_campaign&t2=utm_content&t3=mc_pub&t4=subzone_id
```

宏取自所选流量来源的 `api_config`（name=tracker 参数、value=平台宏），自动追加、保留既有参数与 fragment、`{}` 字面量不编码；配一键复制按钮。活动 41（active）同样实测到可复制链接。

设计决策：宏由流量来源驱动，不提供手动宏选择器；Sub ID 统一 1–10。

## 10. 仍未达成 / 未验证

- **中英切换**：列表层已双端验证通过；编辑器表单与 Dashboard/报表文案尚未纳入 → #474 保持开放。
- **Keitaro 业务维度对标**：#463 Dashboard、#465 Landings、#468 Users、#448 备选 Offer/cost_pull、#436 域名取值探测。
- **e2e 基线**：#447 根因（并行争用假红）已修，三套合跑 45 passed；全量 586 条尚未在 2 worker 下跑完。
- **发布门禁**：#453 仍开放；`workers.dev` 经现有 CF 系代理出口 TLS 握手失败，完整 stage 证据链不可得，部署按用户明确授权越门禁执行，每次部署后补 capture 注册 + 域名对账 + 健康核验。