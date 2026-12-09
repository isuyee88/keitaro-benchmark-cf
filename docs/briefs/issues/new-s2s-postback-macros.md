# Task Brief（2026-12-08 · DEEP）· NEW [p0] S2S 出站宏缺 {external_id}/{sub_id_N}：PropellerAds 回传 400

> 本 brief 按「深度版 + 四元问题」对 NEW 重构：每张票先回答四个元问题，再落标准 brief 结构。实现前先读 issue 最新评论与「关键现状」指向代码。

## 权威对齐
本次生产实证；docs/keitaro-semantic-diff #26；写集 postback-outbound.ts + tests + docs；与 #977 报表无关独立执行。

## 四元问题（深度版）
### Q1 顶尖从业者会做哪些「没在 issue 里写」的事
顶尖从业者不只加宏：会给“未知大括号宏”加显式告警（防再次静默失效——2026-12-04 全角逗号教训），给 external_id 走点击上下文（conversion_click_context）入 rec，并补往返测试（模板→URL→解析闭环，含缺失/超长/编码/NFKC）。
### Q2 他们会从哪些最原始材料入手
从本次复现的 400 URL、conversions/postback_outbox 原文、EntityEditor 占位符清单（含 {external_id}）入手。
### Q3 他们会用哪些具体方法与工具
MACRO_PATTERN 扩展 + ConversionRecord 携带 externalId/subIds（context 物化路径）+ 往返测试 + 单发探针回归。
### Q4 除你我之外，什么能证明正确
PropellerAds 模板回传 200；往返测试全绿；未知宏→admin_logs 告警；回归门禁。

## 关键现状（先读核验，勿跳过）
基 8 宏+时间宏；{external_id} 字面量入 URL→PA 400（已复现，延迟~460ms，attempts=1 终态 failed）。

## 本票交付（深度版，有界）
宏补齐->上下文数据流->告警->往返测试->回传 200 验收。

## 验证（必须绿）
见 q4。

## 交付/回传
- 每个子步一个 PR + PR 描述含 before/after 测量；evidence 落 docs/evidence/2026-12-<id>.md（命令/退出码/数字/repro）。
- 发布走 node ops/run.mjs deploy prod --yes（strict，禁裸 deploy）；issue 写入待 GitHub 令牌恢复后由协调器执行。
