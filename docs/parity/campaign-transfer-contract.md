# Send to Campaign

Issue #104 / #233 的 Action 使用既有 `flows.action_type = send_to_campaign` 和 `action_payload` 保存目标 Campaign ID，无新增数据库列或迁移。目标必须为正对象 ID，API、表单和运行时复用同一解析规则；目标前后空白在执行和表单提交时归一，文本和 HTML Action 的内容字节保留原值。

管理写入与运行时均通过 D1 primary session 核实目标当前存在、active、未归档，禁止指向当前 Campaign。运行时每跳检查真实状态，不根据旧 KV 快照放行不存在、停用或归档的目标。

`followCampaignTransfers` 在同一次 Worker 调用中复用调用方的 Campaign 选择器。执行器自身只有 D1 读取，没有 HTTP 自递归、AE 写入、DO 调用或成本计算。每跳收到同一只读 root 上下文；入口 Campaign、click ID、source、已归一的宏和原始成本由入口建立，目标配置不能重新解析原始查询参数或重算入口成本。

执行器返回入口 Campaign、终点 Campaign、完整有序路径和转移次数。最多允许八次转移，第九次在选择目标前拒绝；自身转移、已访问 Campaign 环路、目标读取失败和选择器失败都关闭流程。八次上限是本项目的运行时资源保护策略，不是 Keitaro 文档声明的限制。父级 Flow 的采集开关和最终归因由主点击入口统一处理，执行器不产生任何记账副作用。

前端 Action 区显示可用 Campaign 名称和 ID，排除当前 Campaign；已保存但当前不可用的目标保持可见，要求修复。加载失败可重试，表单不会自动切换到其他目标。

## 官方对照依据

- [Actions](https://docs.keitaro.io/en/campaigns-and-streams/actions.html)：将访客送至另一 Campaign。
- [Keitaro Best Practices #6](https://blog.keitaro.io/en/keitaro-best-practices-6-cloning-imports-exports/) 的 Send to Campaign 节：保留父级标签与数据，支持多级父子链，父子 Campaign 均可见点击记录；父 Flow 关闭点击采集可停止父级计数。
- [Dashboard](https://docs.keitaro.io/en/reports/dashboard.html)：父子 Campaign 在按点击日或转化日的汇总展示存在差异。日志可见性不等于所有仪表板指标会重复求和；官方此处没有规定本项目成本事件的存储方案。

核对日期：2026-11-10。成本仅在原入口计算一次属于本项目明确合同；跨 Campaign 事件与转化归因以主入口的集成测试和最终统计合同为准。
