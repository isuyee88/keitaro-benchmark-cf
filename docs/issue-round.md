# Issue 轮次台账

把现有轮次 JSON 放在协调工作树的 `.gstack/issue-round/round-state.json`。沿用 `schema: 1`，每项任务有唯一 `id`，可包含 `category`、`status`、`summary`、`issue`、`pr` 和当前 `headSha`。仓库字段 `repo` 默认为 `isuyee88/keitaro-benchmark-cf`。每轮修改任务后执行一次 `apply`，从收件箱重放观察记录并原子写入同目录下的 JSON 快照和分类 `TODO.md`。历史 `release`、`checks` 和 `activeWork` 仍保存在快照。

```powershell
node ops/scripts/dev/issue-round.mjs apply
node ops/scripts/dev/issue-round.mjs report
node ops/scripts/dev/run-report.mjs --project track --label <task-id> --pr <number> --sha <head-sha> --cmd "<command>"
```

同一任务的多个命令可通过 `--task-id <task-id>` 显式归属，以 `--label` 区分检查阶段。项目默认为 `track`，本地事件的项目、PR、完整 SHA 都须与任务身份对应。不同阶段分别保存结果，lint 成功不能清除 test 失败。信号中断、无退出码或 `-1` 退出会记录为 `interrupted/unknown`，保留同阶段此前已确认的断言失败。中断后迟到的断言仍会单独保存。

`report` 只读取快照。快照保存这个消费者的已处理键，共享收件箱的 ack 仍供其他消费者使用。两个文件分别原子替换，JSON 先落盘。若生成 TODO 失败，再跑一次 `apply` 即可从快照恢复。写者由同目录的 `apply.lock` 排他控制。异常终止留下锁时，先确认写入进程已退出，再移除空锁目录并重放。

把现有 webhook receiver 的 `AGENT_INBOX_ROOT` 指向协调工作树。通过认证的事件入队后会触发一次 `apply`。接线前须停用其他 Python 台账写入器及 TODO 渲染器，或使它们遵守同一把 `apply.lock`；不能让不同写者覆盖同一文件。

每个 PR 任务先通过只读核查导入完整 `headSha`，没有冻结 head 的任务不会凭第一条 webhook 推定当前提交。后续 head 变化必须沿 `previousHeadSha` 链推进；同秒乱序事件会重放至稳定，尚不能归属的事件不会标为已处理。PR 有当前 head 时，本地命令需用 `--sha` 归属到该 head。CI 需要 `pull_request`、`workflow_run` 和带有 workflow 名称、run ID、attempt、head SHA 的 `workflow_job` 事件。同一 run 的部分重跑保留未重跑 jobs，每个 job 保存其 attempt，迟到旧结果不会覆盖新 attempt。历史失败按 SHA、workflow、run、attempt 单独保留。

报告保留已收到的失败 job，包括未知 gate 的 job。Workflow summary 与 required checks 分别显示。既有队列中缺少身份字段的旧事件需要通过真实记录补齐，旧 reconcile 格式不能直接补足这些事实。`/local` 仅接受真实布尔结果，或与 `ok: null` 对应的 `unknown/interrupted`；非法请求返回 400 且不入队。耐久收件箱写入失败返回 503，可由调用方重投；已入队但投影失败返回 202，可重放恢复。当前发端不自动按 HTTP 状态重试。receiver 离线、工作树不同、锁冲突或投递节流时，可把事件送回协调工作树的收件箱后执行 `apply`。本变更未配置实际 webhook 订阅或跨工作树转发。

上线和业务证据使用已核对的本地记录导入。命令只读取提供的记录，不会实时访问发布平台。

```powershell
node ops/scripts/dev/issue-round.mjs apply --evidence <verified-evidence.json>
```

- 每份记录提供唯一 `id`、核对时间 `at` 和 `repo`。
- `kind: "release-receipt"` 提供已合并 PR 对应的 `mergeSha` 及验证得到的 `tag`（`gh-<mergeSha>`）、UUID 格式的 `version`、`deploymentId`、`releaseId`、`evidenceMode`、`active`、`health`、`activePercentage: 100`、`scope` 和健康、部署、版本的正整数 `samples`。依据守卫发布归档与实际活动版本和健康核验填写。bypass 必须明确 `strictReaderFloor: false`。
- `kind: "deployment-observation"` 记录发布后的只读复核。提供 `baseline`、对应 `runId` 和 `attempt`、`originalConclusion: "failure"`、`tag`、UUID 格式的 `version`、`deploymentId`、`releaseId`、`evidenceMode`、`active: true`、`activePercentage: 100` 和 `health: true`，以及核对 `scope`、`samples` 中的健康、部署、版本样本数（`health`、`deployment`、`version`）、`ok: true`、`strictReaderFloor` 和 `businessAcceptance`。只读复核按 SHA、run、attempt 匹配已收到的历史 workflow 失败；缺少匹配时显示原失败未关联，不宣称原失败已保留。
- `kind: "business-evidence"` 提供 `taskId`、`baseline` 完整 SHA、`date`、`observation`、`samples`（如 `{"cold": 10, "warm": 10}`）和布尔 `ok`。必须明确冷热分组；不适用的组以 0 和 `groupingReasons` 中对应的理由说明，至少一组有真实样本。基线需对应任务的 merge、head 或无 PR 任务的轮次基线。

导入器只校验记录形状，无法证明归档和平台权威一致，所以发布和业务记录始终标为已导入、待独立核验，不自动生成 verified 认证。旧快照中不满足当前校验的证据保存在 `observations.rejectedEvidence`，避免继续作为有效记录引用。部署 workflow 完成只更新 workflow 状态。上线、业务验收、独立评审和 Issue 关闭仍按仓库现有流程核对。
