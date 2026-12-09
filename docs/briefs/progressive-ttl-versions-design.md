# 渐进式部署（Workers Versions）x 缓存 TTL 三档 —— 设计方案与待讨论点

> 2026-12-08 · 研究阶段。目标：同一 Worker 并存多版本、按流量百分比 A/B（需求：TTL 分三档；IPDB 1 小时）。依据 Cloudflare 官方《Versions & deployments》+ 本机 wrangler 4.164 实测。

## 一、机制（已核实）
- Version = Worker 在某时刻的完整快照：代码 + 静态资源 + 绑定（含 vars）+ compatibility settings；有 id/message/tag；secrets 也随版本（改动 settings/secrets 会产生新版本）。
- Deployment 决定哪个版本在线服务：单版本 100%，或双版本按百分比分流（渐进/AB 即 2 版本 split）；可 0% 挂待命版本。一次部署最多 2 个版本同时分流。
- 保留：30 天后仅保留最近 100 个或正在部署（含任何流量）的版本；只能对最近 100 个做 deploy/渐近/回滚。
- 版本 skew：部署到达全网有时间差，即便 100% 也可能短时间内新旧并存；存储状态（KV/R2/DO/D1）不随版本 —— 两版本的 DO/D1/KV 共享同一数据面。
- CLI（实测）：wrangler versions upload（上传新版本）；wrangler versions deploy <id>@pct，缺省百分比自动补满；--percentage 0-100；wrangler versions list（最近10）。
- 配额：版本数不计入请求/CPU 配额（配额按 Worker 整体）；三版本并存不增加容量消耗。

## 二、TTL 三档映射（env 变量按版本上传）
当前 TTL 相关 env（wrangler vars，读 env-tuning）：
| env | 现值 | 意义 |
|---|---|---|
| CONFIG_SELECTOR_MEMO_MS | 5000 | cfg 选择器 memo |
| FLOW_CLICK_COUNT_TTL_MS | 5000 | 点击流计数缓存 |
| CLICK_CONFIG_CACHE_TTL | 300(s) | live-config 边缘缓存 |
| REPORT_CACHE_TTL / STATS_CACHE_TTL | 120 / 60(s) | 报表/统计 |
| NOTIFICATIONS_CACHE_TTL | 30(s) | 通知 |
| RANGE_LIVE/HISTORICAL_CACHE_TTL | 300 / 3600(s) | 范围报表 |
| IPDB_GENERATION_TTL_MS | 60000 | IPDB 代际 memo |
| IPDB_ASN_MISSING_TTL_MS | 15000 | ASN 缺失重查 |

三档（版本 A/B/C，各自 vars）：
- V1=现状（baseline）：维持现值。
- V2=较长，min=60s：<60s 的提到 60s（CONFIG_SELECTOR 5s->60s、FLOW 5s->60s、NOTIF 30s->60s）；STATS 60s 保持；其余复用 V1。
- V3=更长，min=600s：<600s 的全部提到 600s（cfg memo/flow/notif/report 120->600/stats 60->600/range-live 300->600）；HISTORICAL 保持 3600s。
- IPDB=1h（全版本统一）：IPDB_GENERATION_TTL_MS=3600000、IPDB_ASN_MISSING_TTL_MS=3600000。理由：IP 库按天/周获取，几十秒重查无意义。

## 三、实现路径（入 repo 受审发布入口，不裸 wrangler）
1. 新增受审脚本（如 ops/run.mjs versions upload|deploy <variant>）：上传 3 个变体版本（各自 vars），tag=gh-<sha>-v1/v2/v3 + message。
2. 渐进：baseline 100% → deploy V2@10/V1@90 → 按 /api/health + 命中率/错误率门禁步进 30/70 → 50/50 → 100/0（V2）；再同法换 V3。
3. 观察/回滚：每步可 deploy <旧id>@100 即时回滚；保留最近 100 内，超期自动清理。
4. AB 评估：点击 AE 行加 version/tag 投影，或 Server-Timing 带 @v，按版本分组比 TTB/命中率/错误率。
5. CI 联动：版本上传/部署走受审入口 + release.json（evidenceMode 标注 variants）。

## 四、待讨论点
1. 一次部署只能 2 版本同时分流：三档如何落？方案：两两 A/B（V1<->V2 先、再 V1<->V3），第三个闲置待命；或你希望三档同时在线（官方不支持 3 路）——请拍板。
2. IPDB：ASN_MISSING=1h 的取舍：某 ASN 桶临时缺失时最短 1h 才重查（新 ASN 最坏 1h 不分类）。日更库下可接受；若你想要“缺失先 5min 重试、命中才拉长”，可设 ASN=300s 而 GENERATION=1h——你定。
3. 本仓部署健康校验收敛断言 /api/health 版本==本次上传 id；分流时 /api/health 可能命中任一版本 → 该入口须支持“允许版本集合”或按版本探针（会改受审入口+单测，照例 review）。
4. 版本 skew/共享存储：两版本共享 DO/D1/KV；渐进期缓存命中与归因不受影响（只 TTL 不同）；不可在同版本集跑不兼容 schema（本次仅 TTL 差异，OK）。
5. 配额/容量：请求/CPU 按 Worker 整体，版本数不叠加。请明确你担心的“容量/点击数量限制”具体指哪个（Worker 请求配额 / KV-D1 存储 / DO 实例），我按具体指标核官方数字。
6. AB 度量：点击表暂没记 version tag —— 要不要加（AE 投影）以便按版本量化效果（改动小、观测侧）？
7. secrets 随版本：后续改 secret 会产生新版本并需重新分流（keepSecrets 继承），发布流程要有提示。

## 五、证据出处
- 官方《Versions & deployments》：https://developers.cloudflare.com/workers/versions-and-deployments/
- Context7 /cloudflare/workers-sdk（versions API / keepSecrets）；本机 wrangler 4.164 versions --help / versions deploy --help。