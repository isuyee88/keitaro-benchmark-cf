## 自动部署假成功识别（#1196 D10）

**背景**：`deploy #569` 报 success，但 CF 权威活跃版本仍是旧的（`97301f5b`/`gh-f0ee37a1`），`bbaeb52c` 从未真正生效——是**假成功**。根因：Post-deploy 仅依赖 `curl /api/health` 的 `tag`（无缓存击穿，且 health 可能读到缓存/瞬态新 tag），缺失 CF 权威活跃版本核验。

**本次加固**（Post-deploy health check）：
1. **缓存击穿**：health 请求带 `?cb=$(date +%s%N)`，避免边缘缓存读数。
2. **权威活跃版本核验**：`wrangler deployments status --name keitaro-benchmark-cf` 读取 CF 权威活跃(100%)部署的 Tag；要求其 **== 期望的 `gh-<target>`**。
3. **双信号必须一致**：health tag 与权威活跃 Tag 都必须等于期望，否则**显式失败**并输出"假成功检测"错误与活跃部署快照，绝不静默放行。
4. 保留对 `status=ok` 的校验。

**验证**：YAML 经解析有效（jobs=[deploy]）；改动仅 `.github/workflows/deploy.yml` 1 文件（25+/6-）。

**预期**：若再出现"CI 报 success 但 CF 版本未切换"，本步骤会以权威活跃版本为准显式失败，杜绝假成功。
