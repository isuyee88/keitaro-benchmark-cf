# 点击与转化详情查阅交付

本批承接 #551，在现役 main `f6a5887` 上完成点击与转化共用的详情查阅流程。两类日志复用现有显式字段读取器；按 IDs、Data、Device、GEO、Connection & IP、Parameters、Finance、Calendar、Metrics 固定顺序分组。组内沿用字段目录顺序，空组隐藏，未来字段显示在末尾 Other details，字段值与 available/empty/not_collected/unavailable 语义保持来源约束。

可用的 Click UUID、IP、User agent 提供原生复制按钮，支持 Tab、Enter、Space 和可读状态反馈；剪贴板被拒时保留文字并提示手动复制。未捕获或隐私禁采的原访客字段不提供复制。Missing fields 的计数、展开、分组及原值保留。

验收从两类日志的行操作进入详情，覆盖全部现有字段恰好出现一次、零值和否定值、未捕获上下文、文本惰性渲染、复制成功与失败、Esc 返回焦点、390px 长 UA 无弹窗内部溢出及无 serious/critical axe 结果。先验证 RED，再完成最小实现；定向回归后独立审查并在最终干净 HEAD 执行一次完整 preflight，正常 PR 合并与受控生产发布。

本批没有 API、D1、AE 或字段目录扩展；#495 的状态变更历史与 #584 的 Sub ID 扩展仍按原归属跟踪。Mock 浏览器验收、候选前端配现役只读 API 观察及部署后最小核验分别记账，不将自有域名 API 观察写成原生 remote binding 成功。

## 本地验证记录

- RED `712c0ce`：两类日志浏览器均因缺少分组标题失败；单元两例因分组函数缺失失败，原有 12 例仍通过。
- GREEN `4cf2708`：详情与字段目录单元 24/24；web TypeScript 检查退出 0。详情浏览器首轮 28/30，仅两例手机 axe 被既有弹窗 Documentation 对比度 3.67 阻断；修改该非交互文字为正文颜色后，两例复跑 2/2、退出 0。本轮 30 个用例均已有通过结果，未把首轮失败写成全绿。
- 候选前端 + 现役 API：干净 `4cf2708` 通过自有域名读取现役 `gh-f6a5887…` 的真实点击与转化，两类详情、全字段唯一性、真实剪贴板匹配显示值及 390px 无弹窗内部横向溢出均通过；5 次真实 API 读取、0 拒绝、退出 0。观察前后部署身份一致。
- 本地原档 `.gstack/log-details-observe-4cf2708b4f32b30111df1475bc3723511e0d15ba.json` 保留源 HEAD/tree 和采样标识摘要；截图仅在本机保留。该观察的 `candidateBackendExecuted=false`、`formalLocalRemoteStage=false`，不生成或替代原生 stage 证书。

最终 preflight、独立审查、PR 与实际 Cloudflare 发布身份在 GitHub #551/#589 及合并 PR 回记，避免为发布身份再次改源码并产生第二次发布。
