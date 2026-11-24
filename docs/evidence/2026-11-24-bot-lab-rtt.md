# Bot Lab RTT 判定证据（2026-11-24）

分支：`feat/bot-identification`。本文件是 Task 14 的门禁报告：记录 RTT/客户端指纹分析的**现有数据、缺失数据、判据结论**。分析脚本为 `ops/scripts/dev/bot-lab/analyze.mjs`（本 commit 同一批交付）。

## 结论（Gate Verdict）

**数据不足 —— `rtt:anomaly` / `rtt_diff` 不得提升为超过弱证据的判定。**

- 完整代理矩阵**没有运行**：`tmp/bot-lab-results.jsonl` 只有本地 smoke 的 4 行（且 RTT 字段全为空/为 0，无从统计 `rttDiffMs`）。
- 直连 vs 同城/跨区/住宅代理的 `rtt_diff` 分布**无法比较**（代理格子数为 0）。
- 因此本报告**不提供阈值、AUC、误报率**（无数据支撑，不编造）。
- M4-B 生产 JS/RTT 层（中继验证页、`rtt_diff_ms`/`rtt_ratio` 投影、Turnstile）**不在本任务实施**，待矩阵跑通并证明分离后再立计划。

## 1. 分析脚本与测试

### 1.1 测试

```
node --test ops/scripts/dev/bot-lab/analyze.test.mjs
```

```
✔ p50p95 filters non-finite values and computes p50/p95
✔ rttOf honors HTTP/3 QUIC branch and excludes zero/null RTT
✔ groupStats separates direct vs proxy and counts skipped/error without timing
✔ buildReport and renderMarkdown are deterministic
✔ parseArgs resolves defaults relative to the input path
✔ readRecords parses JSONL and rejects malformed lines
ℹ tests 6
ℹ pass 6
ℹ fail 0
EXIT_CODE=0
```

测试覆盖：direct vs 代理的 `rttDiffMs` 分离（合成数据）、HTTP/3 下 `clientQuicRtt` 回退分支、`clientTcpRtt=0`/RTT 缺失不参与统计、`skipped`/`error` 只计数不入时序、输出确定性、参数默认值推导。全部是**构造数据**，只验证统计逻辑，不断言任何现实结论。

### 1.2 对现有数据运行

```
node ops/scripts/dev/bot-lab/analyze.mjs tmp/bot-lab-results.jsonl tmp/rtt-report.json tmp/rtt-report.md
```

```
[analyze] 4 records → tmp/rtt-report.json / tmp/rtt-report.md
EXIT_CODE=0
```

生成的 markdown（`tmp/rtt-report.md`，gitignored）：

```markdown
# bot-lab RTT report

- source: `tmp/bot-lab-results.jsonl`
- totals: 4 records — ok 3 / skipped 0 / error 1

| client | network | total | ok | skipped | error | nav.ttfb p50/p95 ms | ping.min p50/p95 ms | rttDiffMs p50/p95 ms | rttRatio p50/p95 | colo |
|---|---|---|---|---|---|---|---|---|---|---|
| playwright | direct | 4 | 3 | 0 | 1 | 1675.4 / 1699.6 (n=3) | 261.2 / 261.2 (n=1) | – (n=0) | – (n=0) | AMS (2 distinct / 67%) |
```

关键点：`rttDiffMs` / `rttRatio` 均为 `n=0` —— 现有 4 行里没有任何一行能算出真实 RTT diff，**无任何可作判据依据的 RTT 数据**。

## 2. 现有数据（honest inventory）

`tmp/bot-lab-results.jsonl`（gitignored）当前 4 行，全部 `client=playwright, network=direct`：

| runId | status | colo | httpProtocol | clientTcpRtt | clientQuicRtt | ping.min | 备注 |
|---|---|---|---|---|---|---|---|
| `…5383-1` | error | – | – | – | – | – | 首跑报错，无数据 |
| `…561759-1` | ok | AMS | HTTP/2 | null | null | – | ping 失败（无 RTT） |
| `…779844-1` | ok | AMS | HTTP/2 | null | null | – | ping 失败（无 RTT） |
| `…223371-1` | ok | DFW | HTTP/1.1 | 0 | null | 261.2 | 目标为 `http://localhost:5173` 本地 smoke；`clientTcpRtt=0` 不参与（正确） |

覆盖缺口：

- **无 Modal 行**：Modal 批量未运行（被工作区 spend limit 拦截 —— 来自任务交接上下文，本任务**未尝试再次触发**以规避 spend）。
- **无代理行**：`matrix.json` 三个代理端点 `BOT_LAB_PROXY_DC_SAME / _DC_CROSS / _RESIDENTIAL` 均未提供；`dc-same-city` / `dc-cross-region` / `residential` 三种网络的格子数 = 0。
- **无跨客户端**：`real-chrome` / `node-fetch` / `curl` 均无本地行（唯一本地 smoke 只有 playwright）。
- 唯一带 ping 的行目标为本地 `localhost:5173`，colo=DFW 是直连本地边缘，不是生产 `p.isuyee.com` 的 RTT 采样。

因此「直连 vs 同城/跨区/住宅代理的 `rtt_diff` 分布是否重叠」**当前无法回答**。

## 3. 一旦条件满足后应运行什么

1. 解除 Modal spend limit；提供 `BOT_LAB_PROXY_DC_SAME / _DC_CROSS / _RESIDENTIAL` 三个代理端点（含地区）。
2. 运行完整矩阵：`node ops/scripts/dev/bot-lab/run-modal.mjs --all`（`matrix.json` 定义 `runs: 30`；4 clients × 4 networks × 30 runs = 480 格）。
   - clients：`real-chrome` / `playwright` / `node-fetch` / `curl`
   - networks：`direct` / `dc-same-city` / `dc-cross-region` / `residential`
   - 地区：同城/跨区机房的实际城市、住宅代理出口地区，需代理到位后再填。
3. 结果写回 `tmp/bot-lab-results.jsonl` 后重跑 `node ops/scripts/dev/bot-lab/analyze.mjs tmp/bot-lab-results.jsonl`，看每组 `rttDiffMs`/`rttRatio` 的 p50/p95 分布。
4. 判据：若多组分布的 `rttDiffMs`（ping.min − 边缘 RTT）明显分离且有足够样本 → 才计算阈值/AUC/误报率，作为 JS/RTT 第二计划的输入；若重叠 → 维持 `rtt:anomaly` 弱证据，M4 生产代码不做。**当前尚未达到可下结论的样本量。**

## 4. 客户端指纹观察（AE 生产数据，非模拟器矩阵）

下述指纹来自**更早的 AE 生产数据实测**（`src/lib/tls-stack.ts` 注册表与 `docs/superpowers/specs/2026-11-24-bot-traffic-identification-design.md` §检测层），**不是**本 bot-lab 模拟器矩阵的输出，二者必须区分：

| 栈 | `TLSClientCiphersSha1`（base64） | `tls_lite` | 验证样本 |
|---|---|---|---|
| node | `kXrN3VEKDdzz2cPKTQaKzpxVTxQ=` | `t1_3lbjct7o` | 559 条 + 9 条改 UA 样本（AE） |
| curl | `kTkJ+HAwBvIuoPFncb1wEDLcgfg=` | `t1_xeygzhba` | 23 条（AE） |
| 真人 Edge（HTTP/3） | `3HTt3+R/…`（cipher） | `t1_tc373bat` | 2 条真人 UUID `6a9aef4d-…`、`3276a5e8-…`，QUIC RTT 227/235（AE） |

AE 统计（campaign 41 近 30 天）：681 条中 node 559（全部 `isBot=0`）、curl 23、HeadlessChrome 86、PowerShell 7、Edge 4、测试 2；同 IP `14.117.198.122` 上 Node 281 + Edge/Headless 86 混布。

这些是**指纹/TLS 栈**层面的观察，与 RTT 判据正交；它们支持 `tls_stack`（脚本栈）的硬证据，但不构成 `rtt_diff` 分离的证据。设计文档第 40–41 行已记录：真人浏览器走 HTTP/3 时 `clientTcpRtt=0`、`requestPriority` 缺失是**正常**的，现有 `rtt_anomaly:lt2ms` 会把两条真人 HTTP/3 请求误判为 bot —— 这正是本次分析要求「`clientTcpRtt=0` 不参与、HTTP/3 用 `clientQuicRtt`」的原因，也是 `quic:present` 真人证据规则要抑制 `rtt:anomaly` 的原因。

## 5. 诚实性约束（本报告遵守）

- 无伪造矩阵结果；无分离声明；无 RTT 分离的 AUC/阈值/误报率（数据不存在）。
- 脚本本身无网络请求、不打印代理凭据。
- 本任务未触发任何 Modal spend、未做任何生产部署。