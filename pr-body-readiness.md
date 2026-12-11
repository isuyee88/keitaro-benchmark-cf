## 自动部署第二次 E2E 修复：stage-evidence 就绪探针放宽（#1196）

**现象**：自动部署走到 `Stage evidence` 步骤失败——`vite dev --mode remote` 6.3s 就 ready（路由已注册），但就绪探针 `grep '"status":"ok"'` 180s 达不到。
**根因**：remote 模式下 workerd 本地运行、经远端绑定接入 D1/KV/AE，其 `/api/health` 可能报 `degraded/db:unreachable`（与审计历史一致），使得"必须 status ok"的探针误判服务未就绪而卡死——而真正的业务验收（admin 登录+报表只读）本应由 `prod-stage-check` 完成。
**修复**：就绪探针从"必须 /api/health status ok"放宽为"vite/worker HTTP 可达即可"；把真正的**业务验收判定交给 `prod-stage-check`**（登录 admin + 只读报表，失败会给出明确 login/DB 错误而非 180s 超时）。同步更新 failure-summary 指引文案。

**说明**：若远端 D1/KV/AE 绑定在 GHA runner 确实不可达，`prod-stage-check` 会以明确的登录/查询错误暴露（而非吞在 health 探针里），便于进一步诊断远程绑定连通性。
**验证**：deploy.yml YAML 解析有效；仅改 .github/workflows/deploy.yml。
