# S2S 日志读取契约（#272）

Maintenance → Logs → S2S postbacks 提供两个独立视图：Delivery tasks 读取 `postback_outbox`，Attempt history 读取 `admin_logs` 中 `category=postback AND action=outbound_fetch` 的记录。一次任务可重试多次；历史日志没有可靠的任务外键，因此不强行关联或把两者数量相加。

| 接口 | 口径 | state 值 |
| --- | --- | --- |
| `GET /api/admin/logs/s2s/queue` | 每项出站投递任务 | `waiting`、`retry_pending`、`in_flight`、`delivered`、`failed` |
| `GET /api/admin/logs/s2s` | 每条已落库的出站尝试记录 | `succeeded`、`failed` |

两个接口均要求管理员 Bearer 认证并返回 `Cache-Control: no-store`。不提供清理或重发操作。`waiting` 对应 pending 且 attempts=0；`retry_pending` 对应 pending 且 attempts>0。尝试成功要求 HTTP 2xx 且没有记录错误。

可选参数：`limit` 为 1–100 的十进制正整数（默认 50）；`before_id` 为安全正整数；`entity_type` 为 `campaign_id/source_id/network_id`；`entity_id` 为 1–128 字符精确匹配；`state` 按视图选择。`since`/`until` 接受 UTC ISO 时间（秒或三位毫秒，必须以 Z 结尾），形成 `[since, until)` 区间。所有参数拒绝重复、未知键、非法日期、越界数值或反转区间。不对原始 URL、请求正文或 metadata 提供模糊搜索。

日期筛选使用 `created_at`：任务为创建时间，尝试为记录落库时间。队列的更新时间、下次可用时间和送达时间另行展示。尝试页面提供 HTTP 结果、耗时和累计尝试序号（历史 metadata 缺失时为 null）。

成功响应为 `{ok:true, rows, nextCursor, summary}`，行按 `id DESC` 排序，下一页使用 `before_id=nextCursor`，尾页为 null；同秒记录和新插入不引起重复。summary 对完整筛选集合计数，不受分页游标影响，包含 total 和该视图全部状态计数。前端切换视图或应用筛选会回到第一页，刷新重新读取第一页；上一页通过游标历史恢复。

响应采用字段白名单：目的地只返回 URL origin，隐藏凭据、路径与查询参数；不返回请求正文、lease token 或原始 metadata。错误仅分类为 `timeout/network_error/http_error/delivery_error`；metadata 只提取合法的 attempts 与 queueState。无效旧 metadata 不会使整页失败。数据库失败返回固定 502 `S2S logs unavailable`，无查询细节；界面显示错误及重试，不显示虚假零值或空表成功状态。

Received postbacks 的 Approved/Rejected 表示转化状态，不代表出站 HTTP 投递结果。此视图卡片仅汇总已加载的最近七天最多 100 行以及当前本地搜索匹配行，不再显示固定 Unposted=0。

本地验证采用真实内存 SQLite、应用认证/路由和外部请求桩，覆盖出站 writer → drain → log writer → 两个 reader 的完整链；UI 路由桩验证独立视图、分页、日期/实体/状态筛选、刷新、空态及错误恢复。线上 Preview 与发布验收单独执行，不能以本地验证代替。
