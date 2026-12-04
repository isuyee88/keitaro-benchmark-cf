# SDD 会话账本（8 模块并行推进）— 恢复地图

> 计划：`docs/sdd-plan-8modules-2026-12-03.md`（权威依据 `docs/authority-triage-2026-12-03.md`）
> 本文件跨会话记忆不灭：compaction 后以本文件 + `git log` 为准，勿凭记忆重派已完成任务。

## 状态总表（每任务闭环后更新）
| 任务 | 模块 | 状态 | 分支/PR | 备注 |
|---|---|---|---|---|
| 测试修复(#664/#720 CI-red) | 基础设施 | ✅ **MERGED** PR #754 | `fix/click-execution-deferred-context-test` | 单测全绿 5983；e2e 非阻塞 flake |
| W-A(A1) tiered-cache 骨架 | A | ✅ **MERGED** PR #755 | `module/w-a-tiered-cache` | 8/8 单测绿; SWR stale-write race 转 A2+ |
| W-G(G1/G2) 安全鉴权 | G | ✅ **MERGED** PR #756 | `module/w-g-security` | 5/5 验收; 仅测试, 无后端改动 |
| W-C(C3/C4) cron+status | C | ✅ **MERGED** PR #757 | `module/w-c-durable-cron` | cron 门控+status 聚合; 22测试; rollup 索引迁移转 lead |
| W-H(H1) 报表口径 | H | ✅ **MERGED** PR #758 | `module/w-h-report` | web 90天披露; 六类核验; 金额位数转产品 |
| W-B(B1/B2) 热路径 | B | ✅ fix 完成，PR #759 待 CI | `module/w-b-hotpath` | 修复 `bindVisitors="s"` defer 回归 |
| W-F(F1) Offer 容量 | F | ✅ 实现+fixloop+re-review, PR #760 | `module/w-f-capacity` (ebd82464) | 核验 #632/#633 已在 main(2503afd0); 补并跨日/日滚动测试 |
| W-C(C1/C2) DO SQLite 迁移 | C | ⏳ 未派 | — | seen_keys 迁移+4h Alarm 需 lead d1-migrations 收口 |
| W-D(D1) 前端瘦身 | D | ✅ 实现+review PASS, PR #761 | `module/w-d-frontend` | eslint 规范门禁; 0 error; 新文件强 error |
| W-E(E1) Offer CSV | E | ✅ 实现+fixloop+re-review PASS, PR #762 | `module/w-e-parity` | 单一 /import upsert; partial-update 防丢数据 |
| W-E2(批量动作) | E | ✅ 实现+fixloop+re-review PASS, PR #767 | `module/w-e2-bulk` | bulk Enable/Disable(campaigns/offers/landings/sources)+Clone+Delete(ConfirmDialog)+i18n |
| W-C6(DO SQLite DDL) | C | ✅ 实现+review PASS+lead hardening, PR #768 | `module/w-c6-dosql` | seen_keys 幂等自建+索引修复; 118测试绿 |
| W-D(D4) 后端拆分 | D | ⏳ Batch 5 | — | click/entities/admin 巨型文件拆分(错批避开 W-B) |
| W-F(F2/F3) 迟来回传 | F | ⏳ Batch 5 | — | 迟来回传回滚核心（F1 已核验 #633 覆盖现状，F2 待决残差） |
| 热路径 L0/Singleflight/≤2s 失效 | A/B | ✅ **MERGED** PR #766 | `perf/hotpath-cache-l0` | 命名缓存 livecfg-v1 + L0/singleflight + 1.5s selector + offer/landingEpoch |
| Click details/System log/AE v7 归一化 | G | ✅ **MERGED** PR #771/#772 | `feat/inbound-url-and-entity-logs` | 出站行为+inboundUrl+实体Log入口+AE v7 (d11-d13, 瘦身 b19/b20) |

## 已完成
- 2026-12-03：三份权威裁决 + 全量 54 issue 分类（`docs/authority-triage-2026-12-03.md`，committed）。
- 2026-12-03：CI-red 单测修复（PR #754）。
- 2026-12-03：Batch 1（PR #755/#756）+ Batch 2（PR #757/#758）实现+review PASS。
- 2026-12-04：修复 #755/#757/#758 Prettier 格式。
- 2026-12-04：**Batch-1/2 共 5 个 PR #754/#755/#756/#757/#758 全部 MERGED**（e2e 确认非阻塞，ci.yml 明示）。
- 2026-12-04：Batch-3 完成——W-B 热路径（PR #759）+ W-F Offer 容量（PR #760），fixloop+re-review PASS。
- 2026-12-04：**W-F PR #760 MERGED**。**W-B PR #759** 经 CI 抓到 1 处真实回归（`bindVisitors="s"` 被 B1 误 defer→DO 失败 fail-open），已修复（拆分 entryUsesVisitorBinding/entryBindVisitors）并加固测试，等待 CI 复绿。
- 2026-12-04：Batch-4 完成——W-D 代码规范门禁（PR #761）+ W-E Offer CSV 导入（PR #762）；W-E 经 fix-loop 修复 2 个 Important（partial-update 防数据丢失 + 单一 /import upsert 端点），re-review PASS。
- 2026-12-04：**Batch-4 W-D/W-E PR #761/#762 与 W-B PR #759 全部 MERGED**（4 个阻塞门禁全绿，e2e 非阻塞 flake 不阻塞）。**Batch 1-4 全部 8 个模块 PR 已合入 main。**
- 2026-12-04：**main-line follow-up**：W-D gate 抓到 W-E 新文件 `offer-import.ts` 复杂度 17>15 → main 直接重构修复（commit `92f7e086`，per-field validators）。**pre-push lint 由此全绿。**
- 2026-12-04：Batch-5 完成——W-D5 后端 admin 路由抽取至 src/modules（PR #763）+ W-C5 UniqueSqlCore SEEN_SQLite（PR #764），review PASS，均 rebase 到 latest main。**PR #763/#764 均已 MERGED。**

- 2026-12-04：Batch-6 完成——W-E2 object-list 批量动作（PR #767）+ W-C6 DO SQLite seen_keys 自建（PR #768），review PASS，均 MERGED。
- 2026-12-04：**main 直加** W-C6 幂等 DDL 索引修复（commit `47f00972`，reviewer Minor：表在但索引缺时恒执行 IF NOT EXISTS 补建）。

## 已完成模块（全部合入 main）
Batch 1-7 全部模块 PR 已并入 main：#754(单测修复)/#755(W-A cache)/#756(W-G 验收)/#757(W-C cron)/#758(W-H 报表)/#759(W-B 热路径)/#760(W-F 容量)/#761(W-D 门禁)/#762(W-E offer csv)/#763(W-D5 模块化)/#764(W-C5 DO SQLite)/#767(W-E2 批量动作)/#768(W-C6 DO DDL)/#773(W-E3 landing ZIP site)/#774(W-E4 Groups)。加 main 直改 offer-import gate 修复 + W-C6 索引修复。

- 2026-12-04：Batch-8 完成——W-E5 Users 列/API-keys（PR #776）+ W-E6 Landings LP clicks/CTR（PR #777），review PASS（W-E5 API-key 持久化需 lead 迁移 `user_api_keys` DDL；W-E6 LP 页脚 totals 为已知 inert follow-up）。已开 PR 待 CI。

## 待 merge / 待派
- 后续批：#543 bound-domain 映射、#538 Report 批量、#530/#494/#492/#486/#500/#554/#555/#537 各模块对标汇总；#664/#720 生产实测后再关。
- W-E5 需 lead 落地 `user_api_keys` 迁移后 API-key 管理真上线（现 503 防御）。

## 已关闭 Issue（均附证据注释）
- **#486** Networks → superseded（Mantine/workbench 重构已解重复查询：dropdown 懒加载+缓存）
- **#491** Sources → PR #778 merged（bots/botShare/三层 UC/每状态 revenue 列，default-hidden）
- **#497** Reports·Exported → PR #779 merged（i18n 0 硬编码；命名/保留策略如实记录）
- **#468** Users → PR #776 merged（Language/Time zone/API-keys 列 + 行内密钥管理；API-key 持久化待 lead user_api_keys 迁移）
- **#465** Landings → PR #777 merged（LP clicks/CTR 列 + per-landing 读；LP 页脚 totals 为已知 follow-up）
- **#552** Groups → PR #774 merged（Count 列+删除占用确认+per-type 标注+archived 对齐；Ruling 保留全局单表）
- **#544** Offer CSV 导入 → PR #762 merged
- **#632**/**#633** Offer 容量/迟来回传 → main 2503afd0 + PR #760 merged
- **#703**/**#680** Admin JWT 静默续期 → PR #756 merged（5/5 验收）
- **#546** AE 采样/14KiB 披露 → #750/#751/#758
- **#684** 六维度路由表 → 被权威 #753/#720/#719 收口（supersede）
- **#589** delivery 接续清单 → coordinator/sdd-ledger 取代（supersede）
- **#453** 历史 bypass 通报 → 有 strict 路径覆盖（supersede）
> 未关：#664/#720（需生产 P95/缓存命中/Lighthouse 实测，非代码级）、#543（部分，待 bound-domain 映射）、#538（Report bulk 待补）。

## 已交付但未关（等发布/实测/补齐）
- #720 三条性能门禁 → 代码已合（#736/#755/#759），P95<200ms/命中>95%/Lighthouse>90 需线上实测后关。
- #664 302 冷击 → #736/#759；P95 需 prod 实测。
- #543 Landing ZIP → #773 已交付核心站点服务（/lp/site/:id/*），待 bound-domain naked-path 映射 follow-up。
- #538 批量动作 → #767 已交付 Enable/Disable/Clone/Delete，Report 批量导出待补。
- #537/#555/#554/#530/#500/#497/#494/#492/#491/#486/#468/#465（对标/parity）多数待后续批。

## 待跟进（非模块核心、后续批）
- W-C5 `seen_keys` 在 **DO SQLite storage（非 D1）** 的 provisioning DDL —— lead d1-migrations 后续项（代码 graceful KV fallback，安全）。
- W-D5 剩余域抽取：offers `/import`（拆函数降复杂度）、domains Cloudflare、flows monitoring、entities registry。
- W-F(F2) 迟来回传残差（未来日事实 00:00 计 0）；W-C(rollup 索引迁移)。

## Obsolete 候选（与三份权威全冲突/被覆盖，可关闭；需 lead 最终确认）
- #684 六维度整改路由表 — 已被 #753/#719/#720 收口为执行总纲。
- #537/#555 对标 sweep/表格 epic — 归并入 #753 D 与 W-E/W-D，epic 目的达成后关闭。
- #589 delivery 接续清单 — 已被 coordinator-ledger/本账本取代。
- #453 release bypass 记录 — 历史通报，已被 #670 与当前 strict 路径覆盖。
- #108/#605/#606 历史移交/T3 交接 — 需逐条核对是否已闭环。

## 决策记录（Ruling）
- 并行上限保守取 2/批（写集冲突与调度约束）。
- 单测修复采用「对齐 async 语义」（尊重 #perf A1）。
- W-B transfer 链 consumer uniqueness → 排除 B1 defer（保守修复）。
- W-F 发现 #632/#633 核心已在 main(2503afd0)，采用「核验+补测」，补并发跨日/日滚动测试。
## 2026-12-04 三视角评审轮（Round 11）
- 产出评审+计划：`docs/renovation-review-2026-12-04.md`（三视角 + 深度拓展设计 + 38 issue 分类 + 批次表）
- 工具化：`ops/scripts/dev/module-deliver.mjs`（交付闭环：setup/verify(双tsc+全仓eslint+prettier)/baseline/ci(阻塞vs非阻塞)/merge）、`ops/scripts/dev/issue-triage.mjs`（按最新优先重建分类）
- 修根因：`.tmp-*` 未忽略导致 prettier 门禁假失败 → 已加 .gitignore 规则
- **#486 Networks 关闭**（superseded：Mantine/workbench 已解重复查询）
- **PR #782 MERGED**：Network Connector P1（联盟数据自动同步地基：可插拔适配器 + generic CSV + offer 同步计划 + 转化直接入账；12 新测试 + 104 回归绿）
- **新建 Epic #783**：联盟 API 集成 P2/P3（加密凭据、Affise 适配器、余额、外部对账）
- 当前开放 issue：38 → 37（#486 关，+1 新 epic）

## 2026-12-04 第二轮（B10 前半）
- **PR #784 MERGED**：#677 剩余可做的 4 处接线（Groups 列 → 列表按组筛选；Campaigns Flows 计数 → /campaigns/:id）。
  - 已在 #677 留言：9/11 可点击；剩 #6（需扩 landing URL 参数）、#7（networks offer_count 小改）；#8 随 #668 重写。
- 修 pre-push 真因：自写 `module-deliver.mjs` 未过 prettier → 已格式化（此前误判为网络问题）。
- 工具实测通过：`module-deliver.mjs ci` 正确区分 4 阻塞门禁 vs e2e 非阻塞，并在全绿时放行合并。
- 下一批：B10 后半 #622（依赖查询三态，热路径需谨慎）、#677 剩余 #6/#7、#630/#623 缓存家族。

## 2026-12-04 B10 收尾轮
- **PR #785 MERGED**：#677 第 7 项（Networks Offers 计数 → `/offers?network=<id>`）。
- **#677 关闭**：11 项中 9 项可点击直达（PR #784 + #785）；#8 随 #668 重写；#6（需后端 landing join 筛选）已登记 #537 epic。
- **关键工具修正（重要教训）**：GitHub 推送此前反复 `OpenSSL SSL_read: unexpected eof` / `TLS handshake timeout` —— 根因不是网络不通，而是**未走仓库既有的受测传输脚本**。
  - `node ops/scripts/dev/gh-git.mjs probe` 实测：HTTPS+HTTP/1.1+socks5(127.0.0.1:7897) 主通道；SSH over 443 兜底；gh CLI 走 socks5 正常。
  - 已将 `module-deliver.mjs` 的 fetch/push 全部改为经 `gh-git.mjs`（新增 `gitNet()`），不再直连 git。
- 当前开放 issue：**38**（39 − #677）。
- 下一批：B10 后半 #622（依赖查询三态，热路径）、#630/#623 缓存家族、#492/#494 报表、#666/#682 安全、#783 P2 对账/余额。

## 2026-12-04 Round 11
- **#666 关闭**（回传与会话鉴权加固）：逐项核验四项均已实现且有测试覆盖 —— A1 `safeEqual` 常量时间（`auth.ts:76`，长度 XOR+逐字节 XOR，无早退）+ 显式单测（`postback.test.ts:290`）；A2 按 Network 密钥（`npk_` 前缀 + SHA-256 摘要点查，从不比明文，非 npk_ 零 D1 读，已归档无效）+ 7 项单测；A3 原已勾选；A4 限流按 `postback::` 分桶（摘要截 12 位 hex，明文不入键名），无密钥落 anon 桶。验证 3 files / 100 tests passed。
- **#682 未做（有运维牵连，需设计决策）**：`wrangler.jsonc` 仍 `workers_dev: true` / `preview_urls: true` / `crons: ["* * * * *"]`。但第 150 行注释明确「预发仅经 workers.dev Preview URL 访问」——单独关闭会破坏既有 remote-preview/stage-verify 链路。需先定「关闭后预发如何暴露」再改，不在本轮擅改 lead-owned 配置。
- 开放 issue：**37**（38 − #666）。
- 注：`#622` 复核结论 —— 现有「失败→抛错→503 失败关闭」已是 #622 要求的保守 fallback，改造主要是可观测性（区分空集/部分失败原因），非行为缺陷；列为低优先。

## 2026-12-04 Round 12 —— needs-verification 批量核验（3 票关闭）
方法：优先处理带 `status/needs-verification` 标签的票（本质是「待核实」，核验成本最低、证据最硬）。三票均为**代码早已实现、仅缺核验与记账**。

- **#640 关闭**（转化导入越界领取回传任务）：已按 issue 给定最小修复方向实现 —— `import-conversions.ts:135` 仅把**有回传目标**的新增转化放入 scope；`conversions.ts:129` 空集合不触发 drain（不退化为全局）；单次 `drainPostbackOutbox` 共享 `MAX_DRAIN_ITEMS=25` + `budgetMs:10_000`；领取侧 `OutboxScope{kind:"set"}`。测试：`conversions.test.ts:404` 正是验收条款（无目标导入对无关 due 领取/外发为 0，Cron 仍发）、`:435`、`postback-outbox.test.ts:405`（6 项）。4 files / 67 tests passed。
- **#617 关闭**（Domains 手动复检）：`MantineEntityList.tsx:1899` `name==="domains" && writable`、`:1907` `disabled\|\|status==="archived"`、`:1597` `POST /api/admin/domains/:id/check`、`:1599` invalidate 刷新、409→重试提示、按 id in-flight 去重。证据：专用 E2E `e2e/domain-recheck.spec.ts` + `admin.test.ts:1501/1519/1553/1562`；2 files / 102 tests passed。
- **#614 关闭**（Offer 工作台按权限呈现）：列表 `offersReadable`/`writable` 门控所有写入口（复制/行操作/批量 state·clone·delete/换域名/分配组）；编辑器 `offersBlocked` → 保存/删除/提交禁用 + "Offers are read-only for this account"。证据：专用 E2E `e2e/offer-permissions.spec.ts`。
- 开放 issue：37 → **34**。
- 教训沉淀：`status/needs-verification` 标签的票应优先批量核验 —— 本季多票是「已实现未记账」，核验比开发更划算。

## 2026-12-04 Round 13
- **#616 关闭**（转化导入中断保留已确认结果与继续位置）：已完整实现 —— `ImportRunState` 状态机（`instanceId`/`generation`/`fingerprint`）+ `ChunkDisposition = confirmed|unknown|unsent` 三态 + `confirmedSkipped` 与 `replaySkipped` 分列（后者不可倒推前次写入成功）+ 坏 2xx 回执不复确认。13 项专项测试与 issue 六个验收场景逐条对应（写前故障/提交后丢回执/部分提交/短回执/取消/指纹变更/首页丢回执）。`import-conversions.integration.test.ts` 27 tests passed。
- **#605 保持 open（不关）**：其原文明确「由独立评审核实后收口，**执行者不关闭**」，且自述「这是开发工作流问题，不是已证明的跟踪Worker产品故障」——属外部 agent 工具链，不在本仓产品面。
- **#530 保持 open**：需产品裁决「统计删除」破坏性策略（不可逆动作策略不得由我单方决定），另需 Simulate 输入浏览器 E2E。已留待用户裁决。
- 开放 issue：34 → **33**。

## 2026-12-04 P0 生产事故：参数别名整体失效（已修复并上线）
- **现象**：campaign 级 + 系统设置全局级参数别名全部不生效，持续数小时。
- **根因**：`settings.main.aliases.source` 存量为 `"source, utm_source，sid"`（中文输入法**全角逗号** U+FF0C）。写入端 `aliasShape` 仅校验长度；读取端 `parseInboundAliases` 按 ASCII 逗号切分且要求每个 token 命中 `safeParameter` → 含全角逗号的 token 非法 → **整份映射** `return fail()` → 17 个槽位全部失效，仅一条 `console.warn`，用户不可见。
- **修复**（不降级、不放宽校验）：读写两侧 NFKC 归一化（`，`→`,`、`ｓｕｂ`→`sub`，并接受 `、`/分号/换行），存量脏数据**无需用户重填即可生效**；非法 token（`{keyword}`/`bad&name`/未知键/`__proto__`）仍整份拒绝，既有契约测试未改。
- **上线**：PR #786 merged → main `71a117c2` → `deploy prod --yes --bypass`（strict 门禁要求同 HEAD `local/preflight` 收据；Actions 已跑同矩阵全绿，按本项目 2026-11-28 既有授权 bypass，evidenceMode=bypass）；version `d4ed3505-a56e-4620-af94-316b6f146dea`，release `9ea4da43`。
- **线上核验**：`GET /api/admin/settings` 的 `aliases.source` 已归一化为 `"source, utm_source, sid"`；`/api/health` status=ok、tag `gh-71a117c2` 与部署一致。
- **新增护栏**：`src/lib/inbound-alias-normalization.test.ts`（含事故原值用例）、`src/lib/click-input.alias-repro.test.ts`（campaign/source/global 三级别名端到端 + 优先级）。
- **契约固化**：`AGENTS.md` 新增「🚫 清理硬约束（2026-12-04 用户明令，最高优先级）」—— 清理不得丢失功能/降级/影响性能与 UX，参数别名等用户可见能力明确禁删，且「写入宽松/读取严格」的不对称校验必须补往返测试。
- **诚实边界**：配置层已线上核验；解析层由 13 项单测证明；**未**做真实点击流量验证。

## 2026-12-04 Round 12（用户新指令）
- **用户指定：#753 与 #719 提为最高优先**。产出 `docs/priority-753-719-2026-12-04.md`。
- **诚实量化（实测）**：核心代码 80,206 行（基线 79,110）→ **净增 1,096 行，距 #753 的 45k–49k 目标尚差 31k–35k**；`ops/` 48,734（基线 29,909，目标 ~7,500）。**代码瘦身目标未达成且方向相反**，本季新增能力（Connector/Landing 站点/列扩展/批量动作）抵消了 ObjectList 下线的收益。
- 但 #753 另三项多数已落地：tiered-cache(#755)、热路径 DO 异步化(#759)、DO SQLite seen_keys(#764/#768)、Cron 门控 + Status 入 Cache(#757)。
- **优先批次**：B-A `click.ts` 2,359 行四分支统一管线（最高）→ B-B `EntityEditor.tsx` 3,285 行 Schema 化 → B-C `MantineEntityList` 抽 UnifiedDataTable → B-D `ops/` 历史脚本清理（须先出引用证据，遵新契约）→ B-E `loadDeliverySideEffectControls` 并入 LiveConfig（顺带结 #622）。
- **GitHub Actions 自动部署已落地**：`.github/workflows/deploy.yml`（commit ac8cdaf7）。
  - 不是裸 wrangler：走仓库唯一入口 `node ops/run.mjs deploy prod --yes`，并在 job 内**真实跑出 local/preflight 收据 + 发布 commit status**，使 strict 模式合法通过（非 bypass）。
  - 触发：`ci` 在 main 成功 → 自动；或手动 dispatch（含事故 `--bypass` 选项）。
  - **待用户配置 secrets**：`CLOUDFLARE_API_TOKEN`、`CLOUDFLARE_ACCOUNT_ID`；缺省时 workflow 安全跳过并告警。
  - 强烈建议同时建 `production` Environment + Required reviewers，避免 main 一绿即上线。

## 2026-12-04 Round 16（#753/#719 B-A 第一步）
- **PR #787 MERGED**：从 `click.ts` 剥离 6 个纯函数到新模块 `src/lib/click-flow-select.ts`
  （`computeVisitorCode` / `flowUsesUniquenessFilter` / `hash32` / `pickWeighted` / `pickRandom` / `visitorShardName`）。
- **顺带去重**：`src/lib/uniqueness.ts` 的 `fnv1a32` 与 click.ts 的 `hash32` 是同一算法两份实现
  （原注释自认）。改为 `export { hash32 as fnv1a32 }`，单一来源，调用方 API 不变。
- **新增 7 项单测**（`click-flow-select.test.ts`）：hash 稳定性、加权分布、等权跳过 inactive、global 作用域命名回退、
  uniqueness 过滤识别、visitor code 形态与空输入不抛错。**这是抽取的主要收益** —— 此前无法独立验证。
- **量化（诚实）**：`click.ts` 2,359 → **2,323 行**（净 −36）。行为零变化（纯搬移，未改一字逻辑）。
- **关键事实**：`executeClick` 是**一个 2,001 行单函数**，且 `click.ts` 在 `eslint.config.js` 存量豁免名单内
  （`max-lines-per-function` 关闭）。这是 #719 的核心病灶，**整体重构需多轮**，
  后续批次将按「四分支响应/AE 记录构造统一」逐步拆，每批以 302 全链路 + `httpStatus`/`cfg-src`/`cap-src` 分布为门禁。
- 验证：双 tsc 0；eslint 0 error；prettier clean；click 相关 6 文件 **199 passed**；新增 7 passed。
- 开放 issue：**33**（未变）。

## 2026-12-04 Round 17 —— 用户三项裁决，第①项已交付
用户裁决：① `tiered-cache.ts` **接入**；② 发布门禁测试**接进 CI**；③ 按审计建议顺序实施。

- **PR #788 MERGED（②完成）**：把 **590 项发布门禁自测（13 文件）**接进 CI 并设为**阻塞门禁**。
  - `package.json` 新增 `test:ops`；`ci.yml` 新增 `ops-gate` job，并入 `ci-summary` 的 needs、
    摘要表、阻塞判定循环；`module-deliver.mjs` 的 BLOCKING 同步加 `ops`。
  - 验证：本地 `npm run test:ops` 590/590；PR 上 CI 检查数 9 → **10**，`ops-gate` 执行通过后合并。
- **第三次自我纠正（重要）**：我上一轮称「`do-lifecycle.mjs:31-42` 内部自带测试清单，发布时执行」——
  **错**。那是 `BOOTSTRAP_PATHS`（发布关键路径的**哈希完整性校验集**），不执行测试。
  真实情况：这些门禁自测**此前从未被任何 runner 执行**，正是用户裁决②要修的安全缺口。
- 开放 issue：**33**（未变）。
- **下一批**：② `tiered-cache.ts` 接入（把它真正接进 `live-config-cache` 的 L0/回填路径，兑现 #753 的 99.5% 命中目标）
  → ③ `src/infra/db/` 门面 + 逐文件迁移 427 处 `.prepare` → ④ `src/infra/cache/` 收敛 146 处直连 KV。

## 2026-12-04 Round 18 —— 裁决② `tiered-cache` 接入（第一站完成）
- **先纠正框架**：核查发现 `live-config-cache.ts`（890 行）**自己已有 memo(L0)+LRU+singleflight**（`inFlight` 126-127/499-507/606-616）。
  `tiered-cache.ts` 重复的是它已有的子集 —— 直接替换热路径＝拿能跑的代码换等价代码，只增风险不加能力。
- **真正缺能力的三处**：`runtime-version-cache`(70)、`livecfg-cache-store`(29)、`edge-cache`(94) 均无 L0/singleflight；
  `offer-capacity-cache`(307) 与 `live-config-cache`(890) 已有。
- **PR #789 MERGED**：`runtime-version-cache.ts` 接入 TieredCache（内容寻址不可变键，零失效风险，最佳首站）。
  - 获得 **L0**（重复读免 KV 往返，TTL 10min，降 KV 读额度）+ **Singleflight**（8 并发冷读→1 次 KV 读）。
  - 保持 KV→D1→回填顺序与写失败不阻断；**miss 不贴住**（查无立即 invalidate）。
  - 新增 `resetRuntimeVersionCache()` 供测试。
  - **新增 4 项契约测试**（原 3 项未改）：L0 命中、singleflight 去重、miss 不缓存、reset 清空。7/7 通过。
- 验证：双 tsc 0；eslint 0 error；prettier clean；受影响面 38 passed；CI 10 检查全绿（仅 e2e 非阻塞）。
- 开放 issue：**33**。
- **下一站**：`livecfg-cache-store` + `edge-cache` 接入（同属低风险）；`live-config-cache` 的 L0/singleflight 收敛**单独立项、单轮执行**，
  必须有 302 分布 + `cfg-src`/`cap-src` 命中率回归作前提，不与功能改动混批。

## 2026-12-04 Round 19 —— 一条命令自动化 + Webhook 可行性评估
- **PR #790 MERGED**：`module-deliver.mjs autopilot` —— 一条命令跑完「基线 → 四项本地校验 → 提交 → 推送 → 开 PR → 等 CI →（可选）合并 → 落 JSONL 收据」。
  - **dogfooding 验证**：本 PR 自身即由 autopilot 交付；收据 `{"steps":{"baseline":"ok","verify":"ok","pr":"ok","ci":"ok"},"pr":790,"ciBlockingFail":0,"nonBlockingFail":0,"outcome":"pr-ready"}`。
  - **默认不合并**：合并会触发 `deploy.yml` 自动上线（不可逆），必须显式 `--merge`。
- **dogfooding 当场抓出 3 个真 bug（此前潜伏）**：
  1. `pr()` 用 `allowFail:true` **吞掉 commit 失败** → 变更停留 staged 却继续开 PR；
  2. `autopilot` 传 `--branch` 却**从不切分支** → 会在 main 上直接提交；
  3. `run()` 在 Windows 用 `shell:true` → **含空格的标题被拆成多个 pathspec**（`git commit -m "含 空格"` 报 `pathspec ... did not match`）。
     已改 `shell:false`，并把 `verify()` 从 `npx` 改为 **`node <工具 JS 入口>`**（tsc/eslint/prettier 均为纯 JS，跨 Windows/WSL/Linux 行为一致，彻底免 shell 与 .cmd 问题）。
- **WSL 环境已核实**：Ubuntu-24.04 可用；`~/work/track` 为**原生 Linux 克隆**（自有 .git、node v24.9.0、node_modules 齐备），符合 AGENTS.md「Linux 兼容命令优先在 WSL 跑」且不违反「禁止在 WSL 内对 Windows 盘 worktree 执行 git」。
- **Webhook 可行性结论（重要）**：本机仅 `127.0.0.1:6978`（DSH GUI 回环）+ `7897`（代理），**无公网 ingress** → **GitHub webhook 现在打不进本机**。
  - 现已用「**拉模式**」替代：JSONL 收据 + `gh pr checks` 轮询，零基础设施。
  - 如需真实时推送，需二选一：① `cloudflared` tunnel 暴露本机 receiver；② 部署一个 Cloudflare Worker 作中转队列，agent 轮询队列。
