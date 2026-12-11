## 自动部署改为方案 C（CI-已验证部署）—— #1196（用户定夺）

**背景（三次 E2E 排障）**：方向 A（GHA runner 用 vite --mode remote 连远端 D1 生成 strict stage/business 证据）在 CI 沙箱内**不可行**——workerd 经 remote 绑定连不上远端 D1（/api/health 非 2xx，与审计"本地 health db:unreachable"一致）。
**用户定夺**：自动部署采用**方案 C = CI-已验证部署**。

**改动（.github/workflows/deploy.yml）**：
1. 停用「Stage evidence — generate local-remote receipts」步骤（`if: false`），保留说明；保留 preflight/local/preflight 步骤。
2. Deploy 步骤**统一走 `node ops/run.mjs deploy prod --yes --bypass`**（无论自动 workflow_run 还是手动 dispatch），release.json 如实记录 `evidenceMode=bypass`（该发布不作后续 strict 的 reader floor）。
3. 仍保留：merged PR + 精确 main/tree + D1/DO/上传/健康核验 + 后续「权威活跃版本」假成功识别（#1267）。
4. stage/business 的 remote-联调证据由发布本机在部署后补充/应急；性能门禁已非阻塞（#1272）。

**验证**：deploy.yml YAML 解析有效；仅改该 workflow。
