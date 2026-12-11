## 方案 C 配套：停用 preflight 步骤（#1196）

**现象**：方案 C（--bypass）自动部署在 Preflight 步骤失败——`未生成 preflight 收据`。
**根因**：方案 C 走 `ops/run.mjs deploy prod --yes --bypass`，本身就**跳过 preflight/stage/floor 证据门禁**，不需要 local/preflight 收据；而 Preflight 步骤（为原 strict 设计）在 GHA 上了仍执行并因收据生成失败而报错，成了多余的阻塞。
**修复**：把 Preflight 步骤 `if: false` 停用（与 Stage evidence 一致）；Deploy 直接 `--bypass` 上线（exact-main/PR、D1/DO/上传/健康 + 权威活跃版本假成功识别仍保留）。stage-evidence 已于 #1274 一并停用。
**验证**：deploy.yml YAML 解析有效；仅改该 workflow。
