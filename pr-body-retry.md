## 自动部署：对 Cloudflare 瞬态错误加有界自动重试（#1196，异常自愈）

**背景**：2026-12-11 `f9deb6a7` 自动部署因一次瞬态 `versions-view: SNAPSHOT_REJECTED`（快照一致性校验临时被 CF 拒）失败，需人工重试才上线。按 `docs/engineering-scripts.md` 的异常自愈原则，应对这类瞬时错误自动重试。

**改动（deploy.yml Deploy 步骤）**：把 `ops/run.mjs deploy prod --yes --bypass` 包进 `run_deploy()`：
- 最多 3 次、指数退避（20s/40s/60s）；
- 命中瞬态特征（SNAPSHOT_REJECTED/TIMEOUT/versions-view/versions upload/Cloudflare command failed/Upload fail/ECONNRESET/5xx）→ 重试；
- 非瞬态错误立即失败并显式报告（退出码保留）；
- 3 次瞬态失败仍失败并提示转人工，绝不静默。

**验证**：YAML 解析有效；仅改 .github/workflows/deploy.yml。
