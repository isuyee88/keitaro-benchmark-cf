## 自动部署反复被跳过：perf gate 降为非阻塞（#1196/#1187）

**现象**：自动部署（deploy #574+ 之后）又因 CI 里 `perf gate (302 P95 <200ms & cache-hit >=99.5%, blocking)` 失败被跳过。
**根因**：perf gate 被当作**阻塞**门禁，但生产 302 P95 基线≈403ms（冷击≈728ms）远未达 `<200ms` 目标（见 #1187），且该绩效目标波动（同批次时而 success 时而 failure）→ 几乎每轮合并都触发跳过部署。而 `ops/scripts/dev/delivery-gates.mjs` 早已把 `perf` 列入 `NON_BLOCKING`，口径不一致。
**修复**：把性能门禁**统一定为非阻塞**（收敛于 delivery-gates.mjs）：
- deploy.yml：非阻塞判定由 `*e2e*|*non-blocking*` 扩为 `*e2e*|*perf*|*non-blocking*`（并更新说明注释）；perf 失败/取消不再跳过自动部署。
- ci.yml：`ci-summary` 阻塞循环移除 `perf-gate`，表格标为非阻塞。
性能作为**报告项**继续由 #1187 专项推进（目标 <200ms 不废），但不阻塞部署正确性（quality/unit/qa/cloudflare/ops 仍是阻塞门禁）。

**验证**：两个 workflow YAML 均解析有效；仅改 `.github/workflows/{deploy,ci}.yml`。
