# #137 Postback 闭环实现记录

> 本文记录稳定实现决策；需求范围与验收状态以 GitHub Issue #137 为准。

## 交付决策

- 出站目标继承顺序为 campaign > source > network。非空 campaign 配置覆盖较低层级，`statuses` 按归一后的 conversion type 匹配。
- 转化写入与 outbox 排队同批原子提交。请求路径尝试有限批次即时 drain；未送达任务留在 D1，由每分钟 Cron 继续处理。
- 超时、网络错误、408/425/429/5xx 采用指数退避，最多尝试 8 次；其他非 2xx 结果转为终态。过期租约可由后续消费者回收。
- 同 tid 的相同 payload 重放不改写转化或重复发送；payload 变化更新原转化并递增出站版本。下游请求携带稳定的 `Idempotency-Key`。
- 每次出站尝试写入 `admin_logs`；日志只保留目标 origin，避免持久化 URL path/query 中的标识或凭据。

## 实现范围

- `0031_admin_logs.sql` 创建审计表；`0032_postback_outbox.sql` 创建持久队列表和租约字段。两项迁移均为 expand-only。
- `src/lib/postback-outbound.ts` 构建 GET/POST 请求，替换 conversion 占位符，消费 network offer 参数，并拒绝非 HTTP(S)、凭据和内部目标 URL。
- `src/lib/postback-outbox.ts` 负责原子领取、发送、有限重试、终态记录与租约恢复；`src/cron.ts` 每分钟消费待重试项，并保留原来的小时汇总时刻。
- postback 入站和 conversion 导入共享 outbox 构建与发送逻辑。批量导入只为新建 conversion 排队，避免重复导入补发历史回传。
- 入站支持 GET query、JSON 和 form-urlencoded；`postback.aliases` 可配置 subid、tid、状态、payout 和日期别名。日期会校验后归一为 ISO 时间。
- `lead_status`、`sale_status`、`rejected_status`、`registration_status`、`deposit_status`、`trash_status` 和 `custom1_status` 至 `custom10_status` 支持外部状态训练；外部原始状态保留于 `status_raw`。
- `s2sTimeoutSeconds` 控制单次请求超时。金额货币换算按 Issue 评论留作后续分期。

## 验证入口

- `src/lib/postback-outbound.test.ts`：目标优先级、状态匹配、请求构建和 URL 边界。
- `src/routes/postback.integration.test.ts`：Hono 入站、D1 持久队列、外发请求与审计日志。
- `src/lib/postback-outbox.test.ts`：原子写入、重试上限、永久失败、租约恢复、tid 更新与重复抑制。
- `src/routes/conversions.test.ts` 与 `src/lib/import-conversions.test.ts`：导入路径排队和幂等。
- `node ops/scripts/ci/verify-issue.mjs 137 --e2e`：执行 Issue 专项自动化验证。
- `node ops/scripts/dev/preflight-push.mjs --full`：推送前本地完整门禁。远程 Preview/生产验证证据仍由 GitHub PR 流程记录。
