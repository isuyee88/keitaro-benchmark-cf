# 转化状态追溯与对账交付（#495）

## 批次边界

本批把转化入站、CSV 导入、D1 状态审计、日志详情和交易时间对账作为一个业务流程交付。已上线的默认七天、分页、排序、URL 重开和详情分组直接复用；不重复实施 #594、#600。

保留规范类型、原始状态、Payout、Currency、Attributed、Unique 和原始访问上下文。`conversionId` 仍是既有交易幂等键，界面标注 Transaction ID (tid)，不新增含义重复的交易字段。`clickDatetime` 来自已经验证的点击凭据 `issuedAt`（短引用使用现有归因记录的时间），独立于联盟上报的转化时间和 `contextCapturedAt`；旧转化与未提供可信点击凭据的导入行保持缺失，不用转化时间或上下文时间伪造。

目录数量验收采用本批书面范围豁免：当前十槽参数协议不在本批扩成三十槽，也不为满足 ≥95 列添加无消费者字段。完整 Sub ID 11–30、AE/DO/导出及筛选兼容由开放的 #584 一并交付。该范围划分不声称三十槽已经完成。

## 数据与并发契约

`0064_conversion_status_history.sql` 只扩展 conversions 三列并新增审计表、索引和触发器，不删除或改写历史迁移、既有转化和状态规则。新写器每次实际转换写入携带独立 token。触发器只在该 token 被新写器写入时记录初始状态或实际类型/原始状态/计量桶变化，与原 conversion/outbox/capacity batch 同提交或同回滚。先读旧状态再从应用追加历史的竞态被避免。

完全相同的回传重放不写；纯金额调整不产生状态记录；非法状态迁移和归因冲突不产生成功历史。时间戳是数据库观察接受写入的时间，不是外部请求声称的历史发生时间。旧行不回填凭空构造的初始历史；首次受审计的变化只保存事务当时实际存在的前态。审计界面明确提示早期历史不可恢复。

D1 的语句 metadata 包含触发器写入计数，新写器把至多一行 conversion 的正计数归一为 1。批内 SQL `changes()` 仍用于原有 outbox/capacity 门控。旧安装版本及回滚版本不会改变新 token，因而不触发历史写入，也保持原 metadata 语义；该兼容窗口内不声称有完整审计。

## 读取与界面

鉴权沿用 `/api/admin/*`。`GET /api/admin/conversions/:id/history` 只接受正整数内部行 ID，默认 50、最大 100 条，按不可变自增 ID 倒序及 `before_id` 翻页。未知转化返回 404，历史存储失败返回固定 502 错误，不把故障伪装成空记录。页面仅打开详情后查询历史，状态记录不塞入每一行日志响应。

历史是实时审计视图；日志 `context_snapshot_iso` 只固定原始访问上下文，不把当前状态或审计伪称为历史时点快照。所有显示按文本渲染，原始状态不解释成 HTML。失败可重试，较早记录可继续加载。

## 验收与上线

先执行缺失行为 RED，再验证真实 SQLite 和本地 workerd D1：导入、初态、合法变更、原始状态变更、重放、金额变更、拒绝、事务回滚、并发前态、旧写器兼容与有界授权读取。浏览器验证与真实候选 remote 数据验收分别记账。

迁移必须先经独立只读审查、真实 drift 和 expand-only 守卫，再由 `node ops/run.mjs d1 migrate prod` 应用，才能运行依赖新表的候选远程旅程。测试只新增和更新本轮独有的模拟业务记录，不自动删除远端数据。远程不通属于环境失败，不签成功收据。

最终冻结 clean HEAD 后执行一次完整 preflight，通过独立审查、正常 PR 合并，再从 clean exact-main 使用唯一 guarded 发布入口。发布仅作真实版本、健康、资源和 DO 连续性的最小只读核验。严格证据与 bypass 授权按发布手册实记，不把域名转发或安装版本观测冒充候选后端执行。实际 PR、源码、验收及版本身份回填 #495 和交付总账 #589。

## 固定候选远程验收入口

`ops/scripts/dev/conversion-history-stage.mjs` 启动自己拥有的 Vite `mode=remote` 回环服务器，检查干净 HEAD/tree、生成配置的真实 D1/KV/AE 绑定与数据库健康。输入使用本地受限文件，不把密码、回传密钥或完整下游 URL 放进日志：

```powershell
$env:CONVERSION_HISTORY_STAGE_CREDENTIAL_FILE = '<本地凭据 env 文件>'
$env:CONVERSION_HISTORY_STAGE_FIXTURE_FILE = '<只含授权样本标识的 JSON 文件>'
$env:CONVERSION_HISTORY_STAGE_RUN_ID = '<本次新 UUID>'
node ops/scripts/dev/stage-verify.mjs --base http://127.0.0.1:8817 --check ops/scripts/dev/conversion-history-stage.mjs
```

样本结构为 `{campaignId, flowId, offerId, expectedLocationOrigin, tokenParam}`：三个正整数 ID 使用字符串，目标是无凭据的 HTTPS origin，`tokenParam` 为该已存在独有测试 Campaign 的点击引用参数名（通常 `subid`）。不自动创建或修改 Campaign、Flow 或 Offer。入口请求一次实际点击，只接收 302、不访问目标域；然后使用实际点击引用发送 lead、sale 和一次精确 sale 重放。逐一检查 HTTP 响应、变更计数、精确归因、两条有来源/观察时间的历史、可信点击时间；额外导入一条无点击凭据记录并证明它的时间仍缺失。候选浏览器只读打开本轮交易详情并核对历史与点击时间。AE 事件摄取、云端 DO 执行不在本 stage 认证范围。

每次点击、回传和导入前，在 Git common directory 的 `conversion-history-stage-runs/<run UUID>/` 用现有 durable journal 排他写入 pending，明确成功后才写 done。业务写入不重试；任何未完成 pending 阻止后续 run，必须人工只读对账，不能改名或删除绕过。发生健康/网络失败时不发布成功证据；浏览器、Vite 和 journal 关闭成功后才写完整证据。本固定入口禁用 stage 缓存复用，每次调用都执行选定的新 UUID 与样本旅程。生成绑定配置在启动后验证并记录 SHA-256，在旅程结束和证据发布前重验字节不变。浏览器禁止 Service Worker，只允许本轮交易筛选与精确行历史读取，详情必须匹配本轮交易与点击 UUID。
