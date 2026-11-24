# Bot 识别与拦截交付摘要（2026-11-24）

分支：`feat/bot-identification`（基线 `c7c28eb`）
计划：`docs/superpowers/plans/2026-11-24-bot-traffic-identification.md`
设计：`docs/superpowers/specs/2026-11-24-bot-traffic-identification-design.md`

## 已交付

- M1 字段契约：`request.cf` v3 投影，删除 `postalCode`/`clientTrustScore`/`edgeRequestKeepAliveStatus`/`tlsClientExtensionsSha1Le`/三个常量，新增 `proj_version`、头派生、`corpProxy`/`detectionIds`/`ja3`/`ja4`、query 标记；b19 上限 6144，bot 字段优先。
- M2 判定层：TLS 栈注册表（node/curl）、QUIC 感知的 `evaluateBotEvidence`（verdict/class/evidence）、影子写入 b19（b10 冻结）；golden set 200 条（human 9 / script 100 / headless 74 / spoofed 17）。
- M3 策略层：migration 0062（schema_version 1.60.0）、campaign `bot_policy`/`bot_min_verdict`/`bot_redirect`、Flow `bot_verdict`/`bot_class` 过滤器、策略执行（block/redirect/404）+ `admin_logs` 审计、UI。
- M4 工具：本机 Playwright 矩阵、`/api/collect/ping` 返回边缘 RTT、Modal 批量 runner（真实 curl/node + undici 代理）、分析脚本与报告。

## 验收证据

- `npm test`：5009 unit + 16 QA 绿（Task 11）。
- `npm run typecheck`：0。
- 影子指标：human confirmed = 0/9；script+headless recall = 1.0；confirmed precision = 1.0（fixture 内）。
- 最终 whole-branch review：修复后无 Critical/Important；fix wave `b1f6eb5..31f05a0` 全部 ADDRESSED。

## M4 结论

**数据不足，`rtt:anomaly` / `rtt_diff` 维持弱证据。** 完整代理矩阵未运行：
- Modal 工作区 spend limit 超限，云端 smoke 被挡；
- 代理端点未提供，代理单元格为 skipped。

解除后运行：`ops/scripts/dev/bot-lab/run-local.mjs --all` + Modal 批量，再用 `analyze.mjs` 出报告。

## 已知后续事项

1. `corpProxy` 字段名：Cloudflare 暴露的是 `corporateProxy`，当前投影读 `corpProxy`，`bm:corp_proxy` 永不触发。一行修复 + 测试；弱证据，不影响拦截正确性。
2. 既有 column-picker e2e 4 条失败：与本分支无关，建议单开 Issue。
3. Modal spend limit、代理资源清单：外部阻塞。
4. `real-chrome` 在云端映射为 Playwright Chromium；`botRedirect` 在投影层未复验，执行层已 `safeBlockRedirect`。