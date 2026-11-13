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
| 状态 | `status/needs-verification` / `status/partial` | 代码已完成，等待云端或生产冒烟 / 部分实现且仍有验收缺口；两者都**不得据此关闭 Issue** |

一个 Issue 至少有一个优先级标签、一个领域标签；类型标签按实际选一个（缺陷可同时带 `debt`）。

> Issue 表单自动打标签：`defect` → `bug`，`enhancement` → `enhancement`，`parity-gap` → `debt` + `area/parity`；优先级 `p0/p1/p2` 与表单未自动附加的 `area/*` 需在提交后手动补。
> 当前 Project #4：`keitaro-benchmark-cf Delivery` — https://github.com/users/isuyee88/projects/4（看板/表格视图，事实源仍是 Issue）。

## 3. 里程碑

| Milestone | 范围 | 退出判据 |
|---|---|---|
| `M6.0b 业务闭环` | F1/F2 云端冒烟、F3/F5、F6/F7 残余与 #14 Settings/Maintenance 残余 | `docs/m6-ui-parity-brief.md` §6.4 的 F1–F7 全部通过 |
| `M6.5 清零与验收` | PA-3 视觉基线、PA-7 六态、PA-10 用户任务、PA-11 独立评审 | `docs/m6-ui-parity-brief.md` §11；PA-11 `APPROVED` + PA-10 10/10 |
| `Backlog` | 不阻断 M6.5 的后续能力与债务 | 由用户按价值重排 |

GitHub 只记录里程碑归属与 open/closed；具体状态由 Issue 的 open/closed 与 `status/*` 标签表达。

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
2. 从 `main` 建分支，命名 `feat|fix|docs|chore/<issue>-<slug>`。
3. 一个 PR 只做一个主题；PR 描述按 `.github/pull_request_template.md` 填测试证据与回滚方式。
4. 合并前：
   - 本地 lint/typecheck/unit/脚本自检通过，正常 push 后用 `node ops/scripts/dev/preflight-push.mjs --publish` 发布该 HEAD 的 `local/preflight` status；
   - 本地阶段 build/bundle、真实远端联调通过并归档 exact HEAD/tree、业务记录与产物哈希；GitHub Actions 已停用，不要求旧云端 checks；
   - 功能项打真接口，不用 fixture 冒充；
   - 独立 reviewer 出 `VERDICT: APPROVED`；
   - 提交信息用 Conventional Commits，PR 写 `Closes #N`。
5. 合并后切到精确远端 main，运行唯一的受控本地发布入口；验证 PR head 与 merge tree 相同、本地证据有效后执行迁移、上传、严格生产验收与安全回滚。成功后回填版本和 deployment 证据再清理分支。缺生产验收的 Issue 保持 OPEN，不提前用 Closes 关闭。详见 [本地发布](../ops/runbook/local-release.md)。

## 6. 状态收口

- `status/needs-verification`：代码与单测完成，但缺少云端/生产冒烟。此时 Issue 保持 OPEN。
- 冒烟证据（命令 + 输出 + 退出码 + 环境）贴在 Issue 评论；通过后移除标签并关闭。
- 生产事故、回归、数据错误必须开 Issue，不允许只在会话里处理。

## 7. 与文档的关系

- GitHub Issues/Milestones = 工作项状态的事实源。
- `docs/m6-ui-parity-brief.md` = 需求、范围与验收口径。
- `docs/parity/*` = 差距证据与 Parity Card。
- 文档只写稳定结论与证据，不复制 Issue 列表，避免双写漂移。
