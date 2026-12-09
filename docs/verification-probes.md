# 产线验证探针手册（keitaro-benchmark-cf · 2026-12-08）

> 目的：把 d7 空白与 S2S 400 两项修复的可复跑证明固化（目标 Q4：除你我之外能证明正确）。所有探针为**只读管理端 API**，需 admin JWT（.dev.vars 的 ADMIN_USERNAME/ADMIN_PASSWORD 登入）。

## 0. 登入（拿 token）
```js
const login = await fetch("https://p.isuyee.com/api/admin/auth/login",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({username,password})});
const token = (await login.json()).token; // 加 header authorization: Bearer <token>
```

## 1. 健康与版本（先确认代码在预期 tag）
- `GET /api/health` → 期望 `cloudflareVersion.tag` 含 `gh-6c019067`（=#1096+#1097 已上线）与 `status:"ok"`。

## 2. d7 判别（#1091/#1096）
- `GET /api/admin/metrics/cache-hit` → `.d7Zero`：期望 `absent=0`（bridgeTimeMs 无缺失）且 `valueZero>0`（全是显式 0=子毫秒快击）；观测基建为此长期积累。

## 3. 点击明细无空白（#1097）
- `GET /api/admin/clicks?limit=80` → `.rows[]`：期望 `workerMs` **无一为 null**（0 代表 <1ms 快击，UI 显示 “0 ms”；>0 显示 ms）。若出现 null=大量 → d7 缺失回归信号。

## 4. S2S 回传（#1090）
- `GET /api/admin/logs/s2s?limit=30` → 期望：**无 status>=400 的新记录**；最后一条 PA source-1 400 应停在 2026-12-07T16:22Z（#1090 部署前）；后续 PA 转化出现时 status=200/201 s2succeeded。

## 5. 部署管线（#1098/#1099）
- `gh run list --workflow=deploy.yml`：期望最新 run 的 head 与产线 tag 一致；`/api/health` 版本 == run 目标 sha（部署后健康校验会断言，见 #1099）。
- 注意：run conclusion ≠ 上线（gh-6c019067 实证）；以 /api/health 版本为准。

## 6. 自动监控建议
- 把 2/3 两条探针做成定时（每日），逾预期阈值即开 issue——即“回归秒判”闭环。