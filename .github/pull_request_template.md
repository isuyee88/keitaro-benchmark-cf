## 变更动机

<!-- 为什么需要这个变更；关联的 Issue/差距。 -->

Refs #

## 变更范围

<!-- 说明完整业务模块、关联 Issues、跨页面/API/运行消费者的衔接；不相关重构另行处理。 -->

-

## 测试证据

<!-- 记录联合业务流程、复用证据和新增验证。粘贴真实命令 + 退出码 + 环境；未跑写原因。模块验证在 dev:remote 完成，每次发布仅做最小只读核验，全系统线上对标在最后统一进行。 -->

```text
$ npm run typecheck
exit 0
```

## 回滚方式

<!-- 如何撤销；是否有数据迁移；失败判据。 -->

## 检查清单

- [ ] 已关联本模块全部 Issue；待发布/验收项使用 `Refs #N`，不随合并提前关闭
- [ ] 本地 preflight 通过，已为该 HEAD 发布 `local/preflight` status
- [ ] 本地阶段 build/bundle、实际远端业务验证与产物哈希已归档（不使用 mock 结果代替）
- [ ] PR head/merge tree 可精确对应；上线由唯一受控本地入口执行，不触发 Actions
- [ ] 已说明本次最小发布核验及留给最终线上全系统验收的边界，不重复业务矩阵
- [ ] bundle 门禁未退化（如调整，已书面说明）
- [ ] 未提交 secret / 本机绝对路径 / 真实 token
- [ ] 未手改 `@generated` 文件
- [ ] 文档 / Parity Card 差距表已同步
- [ ] review-gate 已出 `VERDICT: APPROVED`（或说明未跑原因）
