# Issue 轮次台账

把现有轮次 JSON 放在协调工作树的 `.gstack/issue-round/round-state.json`。沿用 `schema: 1`，每项任务有唯一 `id`，可包含 `category`、`status`、`summary`、`issue`、`pr` 和当前 `headSha`。仓库字段 `repo` 默认为 `isuyee88/keitaro-benchmark-cf`。每轮修改任务后执行一次 `apply`，从收件箱重放观察记录并原子写入同目录下的 JSON 快照和分类 `TODO.md`。历史 `release`、`checks` 和 `activeWork` 仍保存在快照。

```powershell
node ops/scripts/dev/issue-round.mjs apply
node ops/scripts/dev/issue-round.mjs report
node ops/scripts/dev/run-report.mjs --project track --label <task-id> --pr <number> --sha <head-sha> --cmd "<command>"
```

同一任务的多个命令可通过 `--task-id <task-id>` 显式归属。信号中断、无退出码或 `-1` 退出会记录为 `interrupted/unknown`，等待完整结果。

`report` 只读取快照。快照保存这个消费者的已处理键，共享收件箱的 ack 仍供其他消费者使用。两个文件分别原子替换，JSON 先落盘。若生成 TODO 失败，再跑一次 `apply` 即可从快照恢复。写者由同目录的 `apply.lock` 排他控制。异常终止留下锁时，先确认写入进程已退出，再移除空锁目录并重放。

把现有 webhook receiver 的 `AGENT_INBOX_ROOT` 指向协调工作树。通过认证的事件入队后会触发一次 `apply`。PR 有当前 head 时，本地命令需用 `--sha` 归属到该 head。CI 需要 `pull_request`、`workflow_run` 和带有 workflow 名称、run ID、attempt、head SHA 的 `workflow_job` 事件。报告保留已收到的失败 job，包括未知 gate 的 job。Workflow summary 与 required checks 分别显示。既有队列中缺少身份字段的旧事件需要补齐；receiver 离线、工作树不同、锁冲突或投递节流时，可把事件送回协调工作树的收件箱后执行 `apply`。本变更未配置实际 webhook 订阅或跨工作树转发。

上线和业务证据使用已核对的本地记录导入。命令只读取提供的记录，不会实时访问发布平台。

```powershell
node ops/scripts/dev/issue-round.mjs apply --evidence <verified-evidence.json>
```

- 每份记录提供唯一 `id`、核对时间 `at` 和 `repo`。
- `kind: "release-receipt"` 提供已合并 PR 对应的 `mergeSha` 及验证得到的 `tag`（`gh-<mergeSha>`）、`version`、`releaseId`、`evidenceMode`、`active`、`health`。依据守卫发布归档与实际活动版本和健康核验填写。
- `kind: "deployment-observation"` 记录发布后的只读复核。提供 `baseline`、对应 `runId`、`originalConclusion: "failure"`、`tag`、`version`、`deploymentId`、`releaseId`、`evidenceMode`、`active: true`、`activePercentage: 100` 和 `health: true`，以及核对 `scope`、`samples` 中的健康、部署、版本样本数（`health`、`deployment`、`version`）、`ok: true`、`strictReaderFloor` 和 `businessAcceptance`。复核结果与原 workflow 结论并列显示，仍需单独的发布收据和业务证据。
- `kind: "business-evidence"` 提供 `taskId`、`baseline` 完整 SHA、`date`、`observation`、`samples`（如 `{"cold": 10, "warm": 10}`）和布尔 `ok`。基线需对应任务的 merge、head 或无 PR 任务的轮次基线。

部署 workflow 完成只更新 workflow 状态。上线、业务验收、独立评审和 Issue 关闭仍按仓库现有流程核对。
