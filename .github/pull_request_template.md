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
- [ ] PR 云端 build/bundle、D1 drift、完整 Preview E2E 通过（不重复本地检查）
- [ ] bundle 门禁未退化（如调整，已书面说明）
- [ ] 未提交 secret / 本机绝对路径 / 真实 token
- [ ] 未手改 `@generated` 文件
- [ ] 文档 / Parity Card 差距表已同步
- [ ] review-gate 已出 `VERDICT: APPROVED`（或说明未跑原因）
