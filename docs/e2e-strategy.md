# E2E 分类策略（core / peripheral / 存档）

> **Issue**：[#1195](https://github.com/isuyee88/keitaro-benchmark-cf/issues/1195) · **核对**：2026-12-11 · **基线**：`28f14c74`
> **观测口径**：Playwright `npx playwright test --list`（类型/导入解析层，不起浏览器服务）
> **样本量**：`e2e/` 共 **111** 个 `.spec.ts`（来源：`Get-ChildItem e2e -Recurse -Filter *.spec.ts`）

## 动机

`e2e/` 下的 111 个 spec 属性差异很大：

- 一部分是**核心业务正确性**（归因、转化、缓存一致性、路由、契约）——将来该当**门禁**；
- 一部分是**外围 UI / 视觉 / 交互 / 主题 / 存档**——价值真实但脆弱、易受环境与基线漂移影响，**不应拖累 CI 收敛**。

因此把 e2e 拆成 Playwright 两个 project：**core**（异步报告运行）+ **peripheral**（按需）。2026-12-15 用户决策后，e2e 已**完全移出主 `ci.yml` 阻塞链路**，改由独立异步 workflow `e2e-report.yml` 执行：结果只产出 PR comment / job summary / 失败 artifacts，**不阻塞合并/部署**，仅作参考；peripheral 仍不进 CI。

## 分类定义

| 类别 | 内容 | 执行策略 | 说明 |
|---|---|---|---|
| **core** | 核心业务正确性（详见下节白名单） | 独立异步 `e2e-report.yml`：`npx playwright test --project=core --shard=X/4`（4 shard） | **非阻塞参考**；失败只发报告，不参与 ci-summary/合并/部署 |
| **peripheral** | 其余全部：a11y / theme / vision(parity) / shell / campaigns / flows / reports / trends / dashboard / entity / flow 交互、settings、i18n 等 | 不进 CI 主流程；本地 / nightly 按需 `npx playwright test --project=peripheral` | 价值真实，但属外围/视觉，按需跑 |
| **存档** | `_capture-*.spec.ts`（m62/m63/m64 等截图/存档类）、`prod-review.spec.ts` 等 | 属 peripheral 之内，默认不阻塞 | 归入外围，不单独建 project |

> 注：core/peripheral 由 `playwright.config.ts` 的 `CORE_SPECS` 白名单决定——core 显式列白名单，peripheral 用 `testIgnore` 排除 core 清单即可，**无需手抄 86 个外围文件**。增减归属只改 `CORE_SPECS` 一处。

## core 白名单（25 个 spec，定义即 `playwright.config.ts` 的 `CORE_SPECS`）

按「业务正确性优先」选取，覆盖：鉴权、归因/转化、日志、缓存一致性、路由交付、容量/计数、契约与权限、S2S/出站、Flow 过滤。

| # | spec | 覆盖点 |
|---|---|---|
| 1 | `auth.spec.ts` | 登录态 / 权限守卫 |
| 2 | `campaign-tracking-parity.spec.ts` | Campaign 跟踪对齐（归因） |
| 3 | `click-log.spec.ts` | 点击日志链路 |
| 4 | `conversion-log.spec.ts` | 转化日志 |
| 5 | `conversion-history.spec.ts` | 转化历史 |
| 6 | `conversion-type-source.spec.ts` | 转化类型/来源 |
| 7 | `s2s-logs.spec.ts` | S2S 回传日志 |
| 8 | `landing-delivery.spec.ts` | Landing 交付路由 |
| 9 | `import-conversions.spec.ts` | 转化导入 |
| 10 | `offer-capacity.spec.ts` | Offer 容量投放 |
| 11 | `object-count-availability.spec.ts` | 对象计数可用性 |
| 12 | `runtime-cache.spec.ts` | 运行时缓存一致性 |
| 13 | `filter-cache.spec.ts` | 过滤器缓存 |
| 14 | `flow-association-cache.spec.ts` | Flow 关联缓存 |
| 15 | `campaign-click-api.spec.ts` | Campaign 点击 API |
| 16 | `country-contract.spec.ts` | 国家契约 |
| 17 | `geo-ip-dbs.spec.ts` | Geo/IP 库 |
| 18 | `bot-ua-catalog.spec.ts` | Bot UA 目录 |
| 19 | `domain-recheck.spec.ts` | 域名复查 |
| 20 | `integrations-capi.spec.ts` | CAPI 集成出站 |
| 21 | `campaign-inbound-params.spec.ts` | Campaign 入站参数别名 |
| 22 | `log-query-lifecycle.spec.ts` | 日志查询生命周期 |
| 23 | `report-access.spec.ts` | 报表访问权限 |
| 24 | `source-s2s-statuses.spec.ts` | 流量源 S2S 状态 |
| 25 | `flow-filters-v2.spec.ts` | Flow 过滤器 v2 |

> ⚠️ 这些归类是「业务正确性」的工程判断起点，不替代逐条人工复核。若某 spec 实为外围/视觉，应移出白名单；反之若外围有核心正确性断言，应补入。

## 执行方式（本地 / CI / nightly）

```bash
# core（CI 主流程）
npx playwright test --project=core --shard=1/4   # 4 分片之一

# peripheral（本地 / nightly 按需）
npx playwright test --project=peripheral

# 只列（不执行）——用于核对白名单归属
npx playwright test --list --project=core
npx playwright test --list --project=peripheral
```

异步 e2e 配置单一真源在 `.github/workflows/e2e-report.yml`（4 shard、`--project=core`；失败 artifacts + PR comment + job summary；非阻塞）。

## 纪律边界

- ✅ 本拆分只做**分类与执行范围**；不删任何 spec、不改 `src/web`。
- ✅ 2026-12-15 用户决策：e2e 独立异步运行、**永不作阻塞门禁**；失败仅发报告（PR comment / summary / artifacts），不阻塞合并与部署。
- ✅ peripheral 留在 `playwright.config.ts` 中供本地/nightly 手动跑，不与 CI 冲突。
- ❌ 若未来用户明确要求把 core 转阻塞：必须**同时**改 `ops/scripts/dev/delivery-gates.mjs` 的 `REQUIRED_GATES`、`.github/workflows/ci.yml` 与 `e2e-report.yml` 触发/依赖，并遵守 AGENTS.md §9「文档→代码回核」纪律。
