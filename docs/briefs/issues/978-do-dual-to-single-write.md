# Task Brief（2026-12-08 · DEEP）· #978 [p1][S7] DO 双写改单写（行写 -2x）+ alarm 合并 + namespace 盘点

> 本 brief 按「深度版 + 四元问题」对 978 重构：每张票先回答四个元问题，再落标准 brief 结构。实现前先读 issue 最新评论与「关键现状」指向代码。

## 权威对齐
承诺 M0 DO 行写 58,549/7 天、#453/判重语义；删除 namespace 必须用户书面授权；写集 uniqueness.ts/UniqueSqlCore.ts/UniqueShard.ts。

## 四元问题（深度版）
### Q1 顶尖从业者会做哪些「没在 issue 里写」的事
顶尖从业者会把“判重语义零变化”作为不可妥协红线：先在测试 DO 量化 dual vs sqlite 行写差、保留 sweepKv 有界回收与 provisioned() 回退，观察期比对 unique 率；清理 namespace 前逐条记录存储并复核。
### Q2 他们会从哪些最原始材料入手
从 M0 DO 用量基线、UniqueSqlCore 写路径与 KV 键分布、118 个 namespace 的最后调用时间/存储（只读 API）入手。
### Q3 他们会用哪些具体方法与工具
SEEN_WRITE_MODE=sqlite 切级联回滚标签（配置级）、行写计数埋点、namespace 盘点脚本（只读）、删除前用户签批。
### Q4 除你我之外，什么能证明正确
行写实测 -2×；unique/repeat 单测全绿+线上 unique 率对比窗口无跳变；sweepKv 不泄漏断言；盘点清单零删除（未授权）。

## 关键现状（先读核验，勿跳过）
dual 写 seen_keys+KV（UniqueSqlCore.ts:174-182）；118 个 namespace 大部分预览遗留。

## 本票交付（深度版，有界）
按 issue 步骤 1-5；清理只在书面授权后执行。

## 验证（必须绿）
见 q4；100% 判重单测绿；无授权零删除。

## 交付/回传
- 每个子步一个 PR + PR 描述含 before/after 测量；evidence 落 docs/evidence/2026-12-<id>.md（命令/退出码/数字/repro）。
- 发布走 node ops/run.mjs deploy prod --yes（strict，禁裸 deploy）；issue 写入待 GitHub 令牌恢复后由协调器执行。
