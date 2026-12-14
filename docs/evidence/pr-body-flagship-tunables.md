## 1) 诚实判定修复（根因：173/173 Errors）

代码请求 flag key `click-kernel-routing`，但 cf-track 应用里没有该 flag（只有空的 Boolean `keitaro`）。SDK 对缺失 flag 原样回传我们传入的 defaultValue（= env 兜底），旧实现把「返回默认值」误判为 `source: 'flagship'` —— 行为全部来自 env 兜底，Flagship 实际未生效，此前探针/证据被误标。

修复：port 改用 `getObjectDetails`（暴露 errorCode/reason）+ 哨兵默认值判定；缺失/失败/哨兵 → `source: 'fallback'`，不再误标。flag key 支持 env `CLICK_KERNEL_FLAG_KEY` 覆盖（无需改代码）。

## 2) runtime-tunables 集中调参层（每层一个 knob，不散埋）

新增 `src/lib/runtime-tunables.ts`：一个 JSON flag（默认 `runtime-tunables`，env `RUNTIME_TUNABLES_FLAG_KEY` 可覆盖）承载**每层一个规范参数名**；Flagship 优先、env 同名兜底、缺省默认；5s isolate memo + 单飞；热路径 `preloadRuntimeTunables`（waitUntil 后台）后由 `getRuntimeTunablesSync` 同步读取，不阻塞 302。

接入的缓存层 getter（单一变量名，无第二份命名）：

- 内容层（config/landing/容量）：`configCacheTtlSeconds` → `liveConfigCacheTtlSeconds` / `capacityCacheTtlMs`
- 选择器层：`configSelectorMemoMs` / `configSelectorSwrSeconds`
- 容量层：`capacityHighWatermarkTtlSeconds`
- IPDB 层：`ipdbGenerationTtlSeconds` / `ipdbBucketCacheTtlSeconds`

## 3) 仪表盘粘贴即可（无需重部署）

cf-track → Flags → 新建 JSON flag `runtime-tunables`：

```json
{
  "configCacheTtlSeconds": 300,
  "configSelectorMemoMs": 5000,
  "configSelectorSwrSeconds": 30,
  "capacityHighWatermarkTtlSeconds": 15,
  "ipdbGenerationTtlSeconds": 86400,
  "ipdbBucketCacheTtlSeconds": 86400
}
```

把空的 `keitaro` 改造/新建为 JSON flag `click-kernel-routing`：

```json
{ "mode": "canary", "canaryCampaignIds": ["59"], "blockedOfferIds": [] }
```

改值后 ~5s 内传播生效，可直接观测 `Server-Timing` 与点击效果验证；无需重部署。

## 验证

- eslint messages=0
- typecheck exit 0
- vitest：runtime-tunables 4/4 + click-kernel 9/9 + canary 4/4 + live-config/offer-capacity 90/90
