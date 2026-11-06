# push-main-guard 红路径演练记录（CI-2 / #75）

- 演练时间：2026-11-06
- 演练动作：本 commit 以 subject 不含 `(#N)`、无 PR 关联的形式直推 main
- 预期：push-main-guard run 置红 + 自动开 `[guard] 直推 main：<sha7>` Issue（label `ops`）
- 处置：属 #75 验收标准第 2 条的授权演练直推，验证后关闭告警 Issue（附本文件链接）
- 证据链：#75 评论汇总（guard run URL + 告警 Issue URL + 处置说明）
