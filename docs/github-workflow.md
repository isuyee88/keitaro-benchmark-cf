# GitHub 跟踪约定

> 2026-11-04 建立。目的：让规划、差距、验收和代码变更各有唯一落点，避免“文档里写了、GitHub 里没有”。

## 1. 四个载体的分工

| 载体 | 职责 | 不做什么 |
|---|---|---|
| **Issue** | 工作项唯一事实源：一个可验收目标 + 证据 + 验收标准 | 不把多个独立目标塞进一个 Issue（大项拆父子） |
| **Milestone** | 阶段闸门；Issue 通过 `milestones` 字段归属 | 不当看板用；不用它表达 Issue 的进行中/已完成 |
| **Project** | 视图层：看板/表格/路线图 | 不存事实；不作为唯一入口 |
| **PR** | 变更单元：代码/文档的评审与合并 | 不承载规划事项；不用长期挂起的“跟踪 PR” |

## 2. 标签

| 维度 | 标签 | 含义 |
|---|---|---|
| 优先级 | `p0` / `p1` / `p2` | P0 阻断主路径或数据正确性；P1 完整后台面必需；P2 可延后 |
| 类型 | `bug` / `enhancement` / `debt` / `ops` / `documentation` | 缺陷 / 新能力 / 债务与差距 / 部署运维 / 文档 |
| 领域 | `area/click-path` / `area/reports` / `area/objects` / `area/settings` / `area/auth` / `area/parity` | 点击链路 / 报表 / 对象 / 设置维护 / 认证权限 / 对标验收 |
| 状态 | `status/claimed` / `status/ready-for-review` / `status/ready-for-release` / `status/blocked`；既有 `status/needs-verification` / `status/partial` 保留 | 认领、待评审、待受控发布、阻塞、待验收、部分实现；标签不是并发锁或关闭证据 |

一个 Issue 至少有一个优先级标签、一个领域标签；类型标签按实际选一个（缺陷可同时带 `debt`）。

> Issue 表单自动打标签：`defect` → `bug`，`enhancement` → `enhancement`，`parity-gap` → `debt` + `area/parity`；优先级 `p0/p1/p2` 与表单未自动附加的 `area/*` 需在提交后手动补。
> 当前 Project #4：`keitaro-benchmark-cf Delivery` — https://github.com/users/isuyee88/projects/4（看板/表格视图，事实源仍是 Issue）。

## 3. 里程碑

| Milestone | 范围 | 退出判据 |
|---|---|---|
| `M6.0b 业务闭环` | F1/F2 云端冒烟、F3/F5、F6/F7 残余与 #14 Settings/Maintenance 残余 | `docs/m6-ui-parity-brief.md` §6.4 的 F1–F7 全部通过 |
| `M6.5 清零与验收` | PA-3 视觉基线、PA-7 六态、PA-10 用户任务、PA-11 独立评审 | `docs/m6-ui-parity-brief.md` §11；PA-11 `APPROVED` + PA-10 10/10 |
| `Backlog` | 不阻断 M6.5 的后续能力与债务 | 由用户按价值重排 |

GitHub Issue 记录里程碑归属、open/closed 和交接状态，是唯一事实源；Project 仅为视图。2026-11-29 协调器创建并回读 claimed、ready-for-review、ready-for-release、blocked；needs-verification、partial 保留。五个主状态互斥，partial 是可并存的范围标记；转移条件和负责方见[三角色规程](three-role-workflow.md#issue-状态与恢复)。评审 heartbeat 按[定期只读评审](three-role-workflow.md#定期只读评审)的现行安排扫描并提供建议，不自动写标签、部署或关票。

## 4. Issue 粒度与父子

- 一个 Issue 对应一个可独立验收的结果。
- 大项用 **父 Issue + 子 Issue**（GitHub sub-issues）：
  - 父 Issue 只保留目标、共享契约、子项清单与总验收。
  - 子 Issue 各自有独立验收标准，可单独开工与关闭。
  - 父 Issue 在全部子 Issue 关闭且总验收通过后才关闭。
- 当前父子结构：
  - #3 → #15–#21（7 个对象编辑器字段）
  - #4 → #22–#26（列表能力）
  - #8 → #27–#29（3 个广告平台）

## 5. PR 流程

1. Issue 先行；没有 Issue 的改动先补 Issue（低风险单行修复除外）。
2. 从当前 `main` 建分支，Codex 分支使用 `codex/<module>-<slug>`。
3. 一个 PR 对应一个完整业务模块或兼容的模块批次，可以关联多项 Issue；不按字段/页面/节点拆 PR。默认一个完整模块对应一个执行会话；只有任务独立且写集不重叠时才按 Issue 分会话。共享数据契约与跨页衔接一起审查，独立回退或协议兼容需要才拆批；PR 按 `.github/pull_request_template.md` 填联合测试证据与回滚方式。
4. 合并前：
   - 本地 lint/typecheck/unit/脚本自检通过，正常 push 后用 `node ops/scripts/dev/preflight-push.mjs --publish` 发布该 HEAD 的 `local/preflight` status；
   - 本地阶段 build/bundle、模块验收通过并归档 exact HEAD/tree、业务记录与产物哈希；GitHub Actions 已停用，不要求旧云端 checks；
   - 功能项按已审查的覆盖 profile 验证。开发/发布工具模块可用 [本地 fixture + 远端契约](local-fixture-development.md)，分别记录本地真实应用与已部署 API 的证据；其他模块继续真实远端业务联调。不能把 fixture 或线上旧代码冒充候选后端的云端验收；
   - 独立 reviewer 出 `VERDICT: APPROVED`；
   - 提交信息用 Conventional Commits；仍需部署或验收的 Issue 写 `Refs #N`，避免合并时自动提前关闭。
5. 合并后切到精确远端 main，运行唯一的受控本地发布入口；验证 PR head 与 merge tree 相同、本地证据有效后执行迁移、单次上传、最小只读版本/健康/资源核验与必要恢复。每次上线不重跑本地远程已通过的业务矩阵；所有模块完成后统一做一次线上全系统对标。回填真实 profile、version/deployment 和未覆盖边界，按下节收口。详见 [本地发布](../ops/runbook/local-release.md)。

## 6. 状态收口

- `status/needs-verification`：明确写缺的是本地远程业务、发布存活核验还是最终线上验收，不能统一写成“未实现”。
- 按 2026-11-14 用户决定，模块级业务验收以真实 `dev:remote` 流程为准；通过并完成发布最小核验后，可关闭已满足范围的子项，无须再跑一遍线上同流程。Issue 要有命令、退出码、环境、PR、版本及复用证据。
- 尚缺功能/业务语义/真实远程结果的子项保持 OPEN。必须在边缘/真实 DO/限流验证的范围与父项 #233/#277 留到最终线上全系统验收，不能用本地模拟或最小发布核验提前关闭。
- 生产事故、回归、数据错误必须开 Issue，不允许只在会话里处理。

## 7. 与文档的关系

- GitHub Issues/Milestones = 工作项状态的事实源。
- `docs/m6-ui-parity-brief.md` = 需求、范围与验收口径。
- `docs/parity/*` = 差距证据与 Parity Card。
- 文档只写稳定结论与证据，不复制 Issue 列表，避免双写漂移。
