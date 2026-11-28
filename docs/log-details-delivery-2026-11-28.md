# 点击与转化详情查阅交付

本批承接 #551，在现役 main `f6a5887` 上完成点击与转化共用的详情查阅流程。两类日志复用现有显式字段读取器；按 IDs、Data、Device、GEO、Connection & IP、Parameters、Finance、Calendar、Metrics 固定顺序分组。组内沿用字段目录顺序，空组隐藏，未来字段显示在末尾 Other details，字段值与 available/empty/not_collected/unavailable 语义保持来源约束。

可用的 Click UUID、IP、User agent 提供原生复制按钮，支持 Tab、Enter、Space 和可读状态反馈；剪贴板被拒时保留文字并提示手动复制。未捕获或隐私禁采的原访客字段不提供复制。Missing fields 的计数、展开、分组及原值保留。

验收从两类日志的行操作进入详情，覆盖全部现有字段恰好出现一次、零值和否定值、未捕获上下文、文本惰性渲染、复制成功与失败、Esc 返回焦点、390px 长 UA 无弹窗内部溢出及无 serious/critical axe 结果。先验证 RED，再完成最小实现；定向回归后独立审查并在最终干净 HEAD 执行一次完整 preflight，正常 PR 合并与受控生产发布。

本批没有 API、D1、AE 或字段目录扩展；#495 的状态变更历史与 #584 的 Sub ID 扩展仍按原归属跟踪。Mock 浏览器验收、候选前端配现役只读 API 观察及部署后最小核验分别记账，不将自有域名 API 观察写成原生 remote binding 成功。
