# Send to Campaign

Issue #104 / #233 的 Action 使用既有 `flows.action_type = send_to_campaign` 和 `action_payload` 保存目标 Campaign ID，无新增数据库列或迁移。目标必须为正对象 ID，API、表单和运行时复用同一解析规则；目标前后空白在执行和表单提交时归一，文本和 HTML Action 的内容字节保留原值。

管理写入与运行时均通过 D1 primary session 核实目标当前存在、active、未归档，禁止指向当前 Campaign。运行时每跳检查真实状态，不根据旧 KV 快照放行不存在、停用或归档的目标。

`followCampaignTransfers` 在同一次 Worker 调用中复用调用方的 Campaign 选择器。执行器自身只有 D1 读取，没有 HTTP 自递归、AE 写入、DO 调用或成本计算。每跳收到同一只读 root 上下文；入口 Campaign、click ID、source、已归一的宏和原始成本由入口建立，目标配置不能重新解析原始查询参数或重算入口成本。

执行器返回入口 Campaign、终点 Campaign、完整有序路径和转移次数。最多允许八次转移，第九次在选择目标前拒绝；自身转移、已访问 Campaign 环路、目标读取失败和选择器失败都关闭流程。八次上限是本项目的运行时资源保护策略，不是 Keitaro 文档声明的限制。父级 Flow 的采集开关和最终归因由主点击入口统一处理，执行器不产生任何记账副作用。

前端 Action 区显示可用 Campaign 名称和 ID，排除当前 Campaign；已保存但当前不可用的目标保持可见，要求修复。加载失败可重试，表单不会自动切换到其他目标。

## 入口观测、成本与最终归因

同一次转移链只生成一个实际 root click ID。每个经过的 Send Flow 可在自己的 Campaign 下记录一次父级入口观测，终点继续遵守所选 Direct、Action、Landing 或 Offer 的交付与采集规则，例如 `do_nothing` 不产生终点点击观测。这些事件共享 root click ID、原始 source、子渠道及规范化输入。唯一性只在最初入口 Campaign 的 DO 计算一次，后续观测沿用该结果。父子日志可通过 root click ID 关联，最终签名 Token 的 Campaign、Flow、Landing 和实际 Offer 归属于终点。

成本只用最初入口 Campaign 的设置计算一次。原入口观测携带此成本，中间 Campaign 与终点事件的成本恒为 0；目标配置的成本及 source 默认值不能重算或替换原值。出站 `{cost}` 宏仍表示原始成本，不因终点统计成本为 0 而清零。

各层 `collect_clicks` 独立控制自己的观测。原入口 Flow 关闭采集时，原入口事件和它承载的统计成本一起被抑制；这笔成本不会转移给中间或终点事件，因此全链已记录统计成本可为 0，而导航及原始成本宏继续有效。任何中间 Flow 关闭采集仅抑制该层事件。

父级事件表示已经发生的有效入口观测，并不承诺终点成功交付。目标存在、状态、黑白名单、路径与 Flow 选择通过后，父级入口可以先记录；若最终 Offer 容量耗尽且没有替代 Offer，响应为 404，仍保留原父级入口及其成本，不伪造终点交付。与此不同，目标停用、归档、不存在、黑名单拒绝或环路使转移链未完成选择，整条链不写点击观测。

全局 `privacy.allowCollectingData = false` 时仍可完成合法导航，但不调用唯一性或访客绑定 DO，也不写入口、终点和 progression AE。以上口径由 `src/routes/click-transfer-accounting.test.ts` 的数据库及真实路由测试锁定，不将各 Campaign 观测相加解释成多次独立付费点击。

## 官方对照依据

- [Actions](https://docs.keitaro.io/en/campaigns-and-streams/actions.html)：将访客送至另一 Campaign。
- [Keitaro Best Practices #6](https://blog.keitaro.io/en/keitaro-best-practices-6-cloning-imports-exports/) 的 Send to Campaign 节：保留父级标签与数据，支持多级父子链，父子 Campaign 均可见点击记录；父 Flow 关闭点击采集可停止父级计数。
- [Dashboard](https://docs.keitaro.io/en/reports/dashboard.html)：父子 Campaign 在按点击日或转化日的汇总展示存在差异。日志可见性不等于所有仪表板指标会重复求和；官方此处没有规定本项目成本事件的存储方案。

核对日期：2026-11-10。上述原入口成本、采集开关和终点失败的记账口径是本项目明确合同，不将其表述为官方未定义的存储细则。
