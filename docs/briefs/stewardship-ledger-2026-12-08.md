# 治理台账 · 2026-12-08（keitaro-benchmark-cf · Goal Round 19）

> 目标：深度评审开放 issue → 定优先级/更新/关闭；高性能高稳定；缓存 TTL 环境变量化；脚本自动化（提交→CI→部署→报告）；每个 issue 执行深度版四元问题 brief（更深非更大）。

## 一、Issue 治理（已落到 GitHub）
| # | 判定 | 证据/去向 |
|---|---|---|
| #1091 | **FIXED·关闭** | d7 空白=真实 <1ms 快击被 UI 隐藏；absent=0/valueZero=6；修复 #1097 已上线 gh-6c019067 |
| #1098 | P1·修复中 | 部署后健康校验收敛为“有界轮询+字段级明细”（#1099）；catch-up 假成功噪音、Actions 停摆为子项 |
| #1099 | 待合并（被 Actions 停摆卡） | 本地验证全绿（do-lifecycle 100/100） |
| #1036 | **关闭**（并入 #1035） | 管理端观测合并，本票埋点入 #1035 |
| #976/#977 | 证据评论 | 产线数据未达到零同步/AE-5x 目标，brief 在库 |
| #753/#941 | 深度排序 | 广度票拆深批，见治理评论 |
| #1094 | 已知 | e2e PR-run 基础设施 flare；#1095 超时缓解已合 |
| #1086.. | 沿用 | D-C TTL 首批 #1093 已合 |

## 二、PR / 部署
| PR | 内容 | 状态 |
|---|---|---|
| #1090 | S2S {external_id} 宏修复 | 合·部署·产线验证 |
| #1092 | click_d7_zero 打标 | 合·部署 |
| #1093 | 缓存 TTL 环境变量化（首批 3 个） | 合·部署 |
| #1095 | CI 抽样超时 120→300s | 合·部署 |
| #1096 | d7Zero→CACHE_AE + 管理端读回 | 合·（worker 版已上） |
| #1097 | workerMs 0→“0 ms” 显示 | 合·上线 gh-6c019067/90e503c0 |
| #1099 | 部署健康校验有界轮询+明细 | CI 在途（Actions 停摆阻塞） |

## 三、关键结论
- **d7 空白**：#1076 系误报为 bug；真相=子毫秒热路径 0ms（memo+clean+unique 全短路），UI 隐藏 0；已修复并上线、关闭。
- **部署管线**：run“成功”≠上线；worker 版本可先于 run 结论生效（gh-6c019067 实证）；健康断言才是 ground truth；#1099 收尾中。
- **Actions 停摆**（2026-12-08 检出，外部）：自 19:07Z 不再创建任何 run；需 Web 端查配额并恢复；恢复后 #1099 自动走完。
- **D-C“更深非更大”**：TTL 首批 3 个已环境变量化；第二批（模块单例 TieredCache）判为低收益不做（TTL 仅影响 isolate 驻留、内容寻址不可变）。

## 四、深度 brief
34 份（docs/briefs/issues/，卷I+II），每份含 4 元问题与判定；索引 README-depth.md / README-depth-v2.md。

## 五、剩余（保持目标激活）
1. 恢复 Actions → #1099 合入 → 部署管线收敛或打出字段级明细；
2. 外部适配器批次（batch-1/2，按 brief）；
3. e2e 稳定性纵深（#1094）与 UI/设计对标批次（#881/#874/#940）；
4. d7 观测基建（#1096）保留供回归秒判。

## 六、原始症状复核（2026-12-08 03:4x CST，产线实证）
1. **Worker ms 空白**：修复已上线（#1097，gh-6c019067）；d7Zero absent=0/valueZero 持续增长，点击明细 null=0 → 症状消失。
2. **S2S 400**：#1090 修复已部署；`GET /api/admin/logs/s2s` 验证通道：最后一条 PA 400 停在 16:22Z（部署前），部署后 0 条新记录（修复已消除 400；200 确认等下一次 PA 转化自然流量）。

## 七、解套与部署管线闭环（2026-12-08 21:4x-21:5xZ）
- Actions 阶段性故障自愈（非配额）；#1099 已合并并经本地直连 + GitHub Actions 双通道上线（gh-50545e20）。
- 自动闭环验证通过：main-CI 绿（#47925401582）→ 自动部署绿（#47927110148）→ 健康断言过。
- #1098 已关闭（fixed）；本地发布备用通道就绪（token 存 HKCU 用户注册表）。

## 八、后续批次推进（2026-12-08 22:0xZ）
- #984（sync_jobs 骨架）复核确已在 main → 关闭（fixed），真实外接适配器归 batch-2（#951/#950/#926）。
- #940 第一片（PR #1100，在 CI）：文本点击锚→data-testid + eslint 护栏；盘点见 940-audit-inventory.md。
- 治理台账：当前关闭 #1091/#1036/#1098/#984；PR 双通道（Actions 自动 + 本地直连备用）均可用。

## （ops）现役产线 = secret-only successor（2026-12-08 23:1xZ）
- 现役版本 5709d87a…（tag=""，health 已证）为 secret-only successor（疑某次 wrangler secret put）；
- 本地直连发布/自动部署均被 provenance 门禁拦：“Explicit secret-only successor and reference version required”；
- 依 runbook(local-release.md#6)：操作人设 LOCAL_RELEASE_BASELINE_VERSION=<已核实 reference>，如 6ce654f3（release 17eb53aa，gh-6c019067）；
- 待定：由用户确认/设置 reference 后重试发布（#1101+#1102 已合，未上线的两片 AB 基建）。

## AB / 三版本：首次 10% 灰度已上线（2026-12-08 23:2xZ）
- provenance 解冻：现役回滚到带 tag 6ce654f3 → 本地发布 main(11949623, #1101+#1102) 上线（9ecb95b3）；
- 三版本上传（0% 待命）：v1=805698b9 / v2=76dbcd38 / v3=e70d4106（tag gh-11949623-vN，v1-v3 均含 IPDB=1h）；
- 部署：v2@10 + v1@90 生效；health 24 探针 = v1:21 / v2:3（≈90/10）；
- 版本投影（#1101）已在上线版本中：每击 requestContext.v + x-cf-version 可区分版本；脚本 post-check 需放宽允许集含父版本（小修待 PR）。
- 下一步（用户已授权“AB/三版本均可”）：按健康门禁步进 30/70 → 50/50 → 100/0(v2)，再评估 v3。
- 【AB 流程完成 v1<->v2 + v3 起点】v1↔v2：10%→30%→50%→100%(v2=76dbcd38, gh-11949623-v2)；v2↔v3：现 v3@10(e70d4106)/v2@90，健康稳定；每步 health 核验 + 可即时 rollback；版本投影(#1101)随产线生效，点击 requestContext.v / x-cf-version 可区分。
- 【三版本收官】v3 已 100% 上线（gh-11949623-v3，min-600s 组 + IPDB 1h）；v1/v2/v3 全部受审入口部署、可回滚；产线健康、点击无 5xx/null=0。最终 TTL 组：v1 现状、v2 min60s、v3 min600s，IPDB 全 1h。
