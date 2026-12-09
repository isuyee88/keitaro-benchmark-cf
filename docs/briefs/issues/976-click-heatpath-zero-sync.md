# Task Brief（2026-12-08 · DEEP）· #976 点击热路径零同步 KV/D1（承接 #664 H1/H2）

> 本 brief 按「深度版 + 四元问题」对 976 重构：每张票先回答四个元问题，再落标准 brief 结构。实现前先读 issue 最新评论与「关键现状」指向代码。

## 权威对齐
承诺 #664 结论、#720 门禁；PR #1085(302 零同步 KV SWR+非阻塞 ipdb)、#1087(t0 ipdb)、#1089(高水位 TTL) 为其先行件；写集 click.ts/live-config-cache.ts/offer-capacity-cache.ts（与 #932 重叠须串行）。

## 四元问题（深度版）
### Q1 顶尖从业者会做哪些「没在 issue 里写」的事
顶尖从业者不只“消灭 await”：会先给每相加 Server-Timing 与 I/O 计数（collectClickSpan），把“热路径同步 I/O=0”写成代理断言（暖路径不得 DB.prepare/同步 KV.get/DO.idFromName），并把冷路径改成 stale-if-error——响应先发、刷新走 waitUntil。
### Q2 他们会从哪些最原始材料入手
不从我的诊断报告入手，而从：实测 302 的原始 Server-Timing 头、CLICK_TIMING_LOG 分相日志、D1 rows_read 归因（io-attribution）、部署版本时间线 + P95 差分（356e5511 快 / 23dd404 回弹）、CACHE_AE 命中率。
### Q3 他们会用哪些具体方法与工具
latency-probe.mjs 多点、单变量 env var A/B（#1089 高水位 TTL 单独翻转并回测）、单飞/SWR/waitUntil 模式、CI 性能回归守护（P95 阈值）。
### Q4 除你我之外，什么能证明正确
代理断言“同步 I/O=0” + 回归测试红→绿 + reconciliation 全绿（AE==D1）+ 独立 reviewer APPROVED + evidence 文档命令/退出码。

## 关键现状（先读核验，勿跳过）
剩 4 处同步源：live-config 选择器 KV(5s expire)、容量 memo→Cache→KV→D1(高水位 15s)、判重/绑定 DO 往返、3 处请求内 D1 直读(side-effects≈170ms/flow-version/paired)。实测 P50 223ms/P90 539ms/45>200ms。

## 本票交付（深度版，有界）
D-A: (1) 测量摊子；(2) 容量/配置 SWR+先响应；(3) 判重 DO 302 前不等待或分档降级(#1033 edge)；(4) 3 处 D1 并入按版本寻址快照；(5) 收货断言+门禁。

## 验证（必须绿）
热路径同步 I/O=0 断言；worker 302 P95 相对 356e5511 不劣化；缓存命中率>95%；D1 行读不增。

## 交付/回传
- 每个子步一个 PR + PR 描述含 before/after 测量；evidence 落 docs/evidence/2026-12-<id>.md（命令/退出码/数字/repro）。
- 发布走 node ops/run.mjs deploy prod --yes（strict，禁裸 deploy）；issue 写入待 GitHub 令牌恢复后由协调器执行。
