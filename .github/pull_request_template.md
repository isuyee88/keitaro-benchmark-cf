## 变更动机

<!-- 为什么需要这个变更；关联的 Issue/差距。 -->

Closes #

## 变更范围

<!-- 只列本 PR 改了什么；不相关的重构请拆到另一个 PR。 -->

-

## 测试证据

<!-- 粘贴真实命令 + 退出码 + 关键输出；跑不了写原因，禁止假装跑过。 -->

```text
$ npm run typecheck
exit 0
```

## 回滚方式

<!-- 如何撤销；是否有数据迁移；失败判据。 -->

## 检查清单

- [ ] 关联 Issue 已写 `Closes #N`
- [ ] 本地 preflight 通过，已为该 HEAD 发布 `local/preflight` status
- [ ] 本地阶段 build/bundle、实际远端业务验证与产物哈希已归档（不使用 mock 结果代替）
- [ ] PR head/merge tree 可精确对应；上线由唯一受控本地入口执行，不触发 Actions
- [ ] bundle 门禁未退化（如调整，已书面说明）
- [ ] 未提交 secret / 本机绝对路径 / 真实 token
- [ ] 未手改 `@generated` 文件
- [ ] 文档 / Parity Card 差距表已同步
- [ ] review-gate 已出 `VERDICT: APPROVED`（或说明未跑原因）
