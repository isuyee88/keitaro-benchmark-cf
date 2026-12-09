# 未提交改动与开放Issue交叉核验快照

> 2026-11-29 补充：下方“原工作树”及9项问题属于 D 盘旧树的历史审计。本会话当前 `C:/Users/isuye/.codex/worktrees/issue108-remote-offer/track` 已是 `598241d`，8个修改文件为 REMOTE/CURL fail-closed 候选；5文件282项测试通过，当前未发现新的高置信度审查问题。历史行号与缺陷不能直接套用为当前候选 finding，#108仍未完成功能。T3 #539返工run ordinal:3已结束，测试定位器修正已读取确认；本地服务 `spawn EPERM`，浏览器验收缺失，转blocked并保持OPEN。流程工具最终配置检查通过、测试41/41；均未提交或部署。GitHub仍有39个OPEN，尚无整票具备关闭证据。

快照依据：本轮认证 `gh` 读取 `isuyee88/keitaro-benchmark-cf` 的全部39个OPEN Issue（含正文/评论）、当前main/PR、仓库发布记录，以及原工作树暂存/未暂存/新增文件。此文不成为第二实时看板；后续状态以GitHub原票和#589为准。没有据本轮审计关闭任何票。

后续验证：协调器已在 T3 候选启动实际本地应用，目标浏览器15项为13通过、2失败（exit 1），数据回升测试前提及缓存行为已交原会话返工；不是浏览器验收通过。交接工具补齐可信绝对 Git 路径后，配置检查通过、测试43/43（0 skip），独立审查通过本地工具范围。#141 浏览器后退复现已回填原票，不新增重复 Issue。快照其余判断保留历史时点。

## 基线与审查边界

- 原工作树：`D:/suyee/affiliate/track`，`feat/bot-ua-catalog-20261128@fae2287`，落后已核对main `598241db497ebefcfb821ee6b12af57cace40423` 156个提交，没有独有提交；未提交补丁中包含已由其他PR交付的范围。不得整体搬运旧树覆盖main。
- 新流程候选：`C:/Users/isuye/.codex/worktrees/three-role-workflow/track`，分支 `codex/three-role-workflow`，以上述main为基线；原工作树未被本轮实现修改。
- 原改动聚焦16个Vitest文件217项通过；expand-only守卫13项、UA转换2项通过；`git diff --check`通过。不是全系统或生产验收。
- 当前没有充分证据整票关闭任何一个OPEN Issue；“部分已上线”不能写成“完全未处理”，“本地候选”也不能写成“已交付”。

## 已交付范围及开放票余项

| Issue | 已确认范围/剩余条件；均保持OPEN |
| --- | --- |
| #46 | #598已交付Sources/Networks筛选全集、空结果Σ及跨页；Campaigns/Offers/Landings等其余共享列表未闭环，不能整票关闭 |
| #108 | 原树有REMOTE/CURL异步候选；Offer各类型、LP preload/action、安全抓取、Click API和真实投放语义仍待闭环 |
| #141 | #594日志分页/排序/URL、#601观察窗口已有交付，部分评论的“未提交”已过时；完整报表状态、组合AND/OR与UC仍有余项 |
| #443 | 网络根因/临时连通与Worker样本已有；真实客户端性能未通过，用户本轮收紧到P95<200ms，不能用Worker指标结案 |
| #453 | 发布通路及reader-floor恢复有进展，历史发布为bypass；strict证据/性能范围仍缺，不重标历史为strict |
| #465 | Landing指标目录、页面溢出/混语及完整消费者验收未证明整票完成 |
| #468 | Users语言、时区、API keys管理/列仍有未完成范围 |
| #474 | 列表chrome、实体/编辑器双语一致性仍未全平台闭环 |
| #480 | Next statuses UI已有；运行语义和国际化待核验 |
| #486 | #598Networks工作台已上线；其他重复查询/批处理及对标性能范围未全满足 |
| #491 | #598Sources工作台已上线；列目录差距和编辑器i18n仍开放 |
| #492 | Create Report维度/指标目录、保存报表、自动运行与国际化未完整交付 |
| #494 | 跨页CSV及#607可靠性已交付；异步大导出、目录统一/偏好同步仍开放 |
| #497 | 搜索/Format/Size/行操作已有，CSV可靠性已交付；i18n、命名和保留策略仍缺 |
| #498 | 时间四档已有；图表口径本地候选须区分main；指标目录/UC/默认范围/title/i18n余项。最新证据已撤销“参考站支持非时间维度分组”的历史误判 |
| #499 | Main共享字段只读对齐已有，扩展项保留；保存/刷新/重开/API/运行消费仍需核；i18n→#474、Sub11–30→#584 |
| #500 | #596 UA catalog已合并上线（512规则/249启用）；IP名单规范化候选、replay、双语及真实stage等未全部完成 |
| #530 | 模拟器输入接线和mock回归已有；批量随机输入、真实统计链和DeleteStats策略仍缺 |
| #537 | 系统父项；列目录、查询消费者、i18n/导出等余项不能以单页交付替代 |
| #538 | ObjectList批量动作及其权限/消费者仍待完整交付 |
| #539 | 页码/首末页/六档页大小已有；跳页、旧URL、多页兼容与完整验收仍缺 |
| #540 | With clicks状态筛选仍未证明完整交付 |
| #541 | 通知中心实际功能及账户版本/构建信息仍未证明完成 |
| #542 | 广告平台原生转化回传与真实联调仍开放，静态Integrations卡片不构成实现 |
| #543 | Landing ZIP多文件解包/托管与子资源/CTA验收仍开放 |
| #544 | Offer CSV导入及幂等/边界验收仍开放 |
| #545 | 7天上下文之外的归因窗口/迟到回调仍有明确能力边界，不能报告任意长期无丢失 |
| #546 | AE采样、大小限制/丢弃及对账披露仍未完整满足 |
| #549 | AA对比度缺陷及复验仍开放；不能把自动扫描当全部可访问性 |
| #552 | Group作用域和Count需明确裁决与消费者验收 |
| #553 | 管理端CSP/XFO与现有鉴权存储的安全范围仍开放 |
| #554 | sticky/首列/长名称已有修复；键盘、双向滚动、窄屏验收未全 |
| #555 | 对象列表迁移已有；日志/报表其余消费者和系统体验未全 |
| #556 | ADR/spike及对象迁移已有；目录/editor/bulk等父项余项仍开放 |
| #580 | 本地巡检断言加强未上线；locale与真实成功状态仍有问题，完整已认证生产巡检未完成 |
| #584 | Sub11–30共享解析/保存/投放/回传/过滤/导出全链未完成 |
| #589 | 跨会话交付总账，按子模块真实交付维护；不是完成一个工具后就能关的票 |
| #605 | 请求型号与实际provider执行元数据错配尚未通过真实修复验证 |
| #606 | 本轮固化三角色、技能/指标及本地候选检查；T3项目映射、queue/send、子任务终态与重启恢复仍未实测闭环 |

## 交付证据锚点

- #594 merge `4503c66a4fb35e1a8234971df5d909c1a9aa0ac0`：日志分页/排序/URL；后续#601补观察时间/深链接。
- #596 merge `6eef30bdbeecb42ad708b6dd34a7958066f522f4`：UA catalog，#595已关闭。
- #598 merge `d9f2d8578bfebcb14a6d6373167b4f6c26fd7e53`；release `6942c94e-5457-478e-9673-045b1fdcf54a`、version `93e2655e-493e-4e60-9d91-fcfc9cbee3d0`、deployment `f83bcc85-ee79-471a-80bb-b56f7454724f`。真实HTTP/浏览器工作台证据已回填，deployment smoke 4/0/0；bypass不是strict stage。
- #607 merge `598241db497ebefcfb821ee6b12af57cace40423`；release `daf0fa7e-911e-47aa-b3cf-0907a452c842`、version `b39a1fe9-edc8-45e2-b11c-8148f0a5b82d`、deployment `d426c8e7-6af8-4132-bf85-decf488ef635`；#536已关闭。
- 实时额外核对#582/#595/#536/#550/#535/#548/#547/#551均已CLOSED，不重复关或另造欠账；当时唯一OPEN PR为#557。

## 原未提交改动的可操作问题

以下针对旧树diff，不要求将旧实现重做。优先保留已合并主线的后继实现，再迁移仍必要的局部修复。

1. `src/routes/admin.ts:260`：指标排序KV写入expirationTtl=30低于平台最小60，写入失败被吞，反复全量聚合。
2. `src/routes/report.ts:238`：筛选已确定空集合仍查全局AE；AE错误/组数上限会让空列表变502，不能可靠返回零Σ。
3. `web/src/lib/entity-metrics.ts:34`：删除空数组null后，legacy列表加载中也显示确定零值，须由调用方成功状态区分未加载/真实零。
4. `web/src/lib/use-log-query.ts:22`：恢复旧cursor但重新计算相对窗口，刷新深链接混用新窗口/旧游标；主线后继实现已保存观察时间。
5. `web/src/lib/log-query.ts:75`：全部cursor历史进入查询串，实际140个cursor已达16,840字节，深分页刷新/分享超过Workers文档16KB URL上限；复用主线fragment/有界分页实现。
6. `e2e/prod-review.spec.ts:101`：新增固定英文标题未固定locale，中文页面被误判；先固定语言或按实际语言匹配。
7. `src/routes/click.ts:1849`：REMOTE实际Location与原抓取URL不同时，decision仍报告原URL，Click API info/force redirect会给错目的地；主路由和独立运行投影需一致。
8. `src/routes/click.ts:1859`：capacity-offer只写marks而未进入clickSpans，真实容量D1回源被记成无d1From，会污染冷热性能分类。
9. `src/routes/click.ts:1850`：Simulate的dryRun仍触发REMOTE/CURL真实外部抓取，第三方可能记录模拟投放；需透传dryRun，配对/独立路径都验证零外部fetch。

Status只断言dialog可见仍不足以完成#580，但这是旧测试已有的语义缺口，不能仅因本次断言替换就当作新引入的独立缺陷。后续仍须成功内容/关闭/负控。

## 新流程退出范围

新交付是本地工程工具/规程，Worker上传、DB联调和真实产品性能验收不适用。配置检查证明文件策略，实际MCP调用、角色加载、任务服务身份、队列恢复和生产验收分别记账。详见[AGENTS.md](../../AGENTS.md)和[验收契约](../acceptance-contract.md)。（原文链接的两份三角色文档已于 2026-12-10 删除。）
