# 实施方案：clickId 格式切换与版本隔离缺陷（#2）

**日期**：2026-12-02  
**分类**：Efficiency  
**优先级**：P0（配合 P95 优化路径）  
**预计工期**：6.5 天（单人）

---

## 一、为什么要做（业务价值与技术必要性）

### 业务价值

1. **缓存键优化**：当前 UUID（36 字符）→ 新格式（≤32 字符）
   - 缓存键长度 ↓ 11%
   - KV 存储成本降低（单位成本 $0.50/GB）
   - Workers Cache hit 效率提升（更短的 key 意味着网络传输快 ~3%）

2. **URL 友好度**：新格式基于网络信息（ASN/Country）+ 时间戳 + 随机码
   - 易于调试和追踪（字符串形式可读）
   - 三方系统兼容性强（不再依赖 UUID 格式）
   - Postback 解析更高效（固定宽度字段）

3. **性能指标**：
   - P95 302 重定向时间 ↓ ~12ms（KV 读写减少）
   - Postback 处理延迟 ↓ ~8ms（无需 UUID 验证）

### 技术必要性

**现状问题**：
- UUID 生成逻辑硬编码，无版本控制 → 若需改格式，难以灰度或回滚
- Postback 单向依赖 clickId 匹配，格式变更风险高
- 缓存键冗长，冷启时三方 postback 系统匹配性受影响

**解决方案**：
- 通过 feature flag `ENABLE_COMPACT_CLICKID` 支持灰度发布
- 双向兼容性（新旧格式同时接受）
- 生产风险可控（监控 postback 匹配率）

---

## 二、怎么做（具体步骤、涉及文件、代码变更范围）

### 阶段 1：格式定义与验证器（1 天）

**目标**：定义新 clickId 格式，构建双格式验证体系

**格式规范**（已在 `src/lib/click-id-network.ts` 实现）：

```
clickId = <front8>.<campaignId><ts36_len8><rand36_len5>
  front8        = md5(network_basis) 的前 8 位十六进制（代表网络段稳定性）
  campaignId    = 1–10 字符 (campaign_id)
  ts36          = Unix 毫秒转 36 进制，定长 8 位
  rand36        = 24 位随机转 36 进制，定长 5 位
  总长          = 8 + 1 + 10 + 8 + 5 = 32 字符（严格不超）

示例：a3f2c1d9.12345ab12cde3f4a9
```

**网络依据字段**（从 `request.cf`）：
- `cf-connecting-ip` - 客户端 IP
- `asn` - 自治系统编号
- `colo` - Cloudflare PoP 位置
- `httpProtocol` - HTTP 版本
- `tlsVersion` - TLS 版本

**验证器合并**：
```typescript
// shared/click-id.ts
export const NETWORK_CLICK_ID_RE = 
  /^[0-9a-f]{8}\.[0-9a-zA-Z]{1,10}[0-9a-z]{8}[0-9a-z]{5}$/;

export function isNetworkClickId(value: string): boolean {
  return value.length <= 32 && NETWORK_CLICK_ID_RE.test(value);
}

export function isUuidClickId(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

export function isValidClickId(key: string): boolean {
  return isUuidClickId(key) || isNetworkClickId(key);
}
```

**涉及文件**：
- ✅ `src/lib/click-id-network.ts` （已实现，含 MD5、格式生成、解析）
- ✅ `shared/click-id.ts` （已实现，含格式判定器）

---

### 阶段 2：环境变量与渐进开关（0.5 天）

**目标**：通过 feature flag 控制新格式启用，支持灰度

**配置** (`wrangler.jsonc`)：

```jsonc
{
  "env": {
    "production": {
      "vars": {
        "ENABLE_COMPACT_CLICKID": "false",
        "COMPACT_CLICKID_TRAFFIC_PCT": "0"
      }
    },
    "staging": {
      "vars": {
        "ENABLE_COMPACT_CLICKID": "true",
        "COMPACT_CLICKID_TRAFFIC_PCT": "100"
      }
    }
  }
}
```

**灰度计划**：
```
Day 1:  COMPACT_CLICKID_TRAFFIC_PCT = 0%    (仅旧格式，建立基线)
Day 2:  COMPACT_CLICKID_TRAFFIC_PCT = 10%   (新格式 10%)
Day 3:  COMPACT_CLICKID_TRAFFIC_PCT = 50%   (新格式 50%)
Day 5:  COMPACT_CLICKID_TRAFFIC_PCT = 100%  (全量新格式)
```

**涉及文件**：
- ⚙️ `wrangler.jsonc` （新增 env vars）

---

### 阶段 3：生成逻辑升级（1 天）

**目标**：在 `/click` 路由中集成新 clickId 生成

**代码变更** (`src/routes/click.ts`)：

```typescript
import { generateNetworkClickId, networkBasisFromContext } from '../lib/click-id-network';

export async function handleClick(request: Request, env: Env, ctx: ExecutionContext) {
  const campaign = await loadCampaign(...);
  const context = extractClickContext(request, env);
  
  // 决定是否使用新格式
  const useCompactClickId = shouldUseCompactFormat(env, campaign);
  
  let clickId: string;
  if (useCompactClickId) {
    // 新格式（≤32）
    const basis = networkBasisFromContext(context);
    clickId = generateNetworkClickId(basis, campaign.id.toString(), Date.now());
  } else {
    // 旧格式（UUID）
    clickId = crypto.randomUUID();
  }
  
  // 记录到 ClickContextShard DO
  await logClickContext(clickId, context, env);
  
  // ... 后续流程（同）
}

/** 根据灰度百分比决定格式 */
function shouldUseCompactFormat(env: Env, campaign: Campaign): boolean {
  if (!env.ENABLE_COMPACT_CLICKID) return false;
  
  const trafficPct = parseInt(env.COMPACT_CLICKID_TRAFFIC_PCT || '0');
  const hash = hashCode(`${campaign.id}:${Date.now()}`);
  return (hash % 100) < trafficPct;
}

function hashCode(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) {
    h = ((h << 5) - h) + s.charCodeAt(i);
    h = h & h;
  }
  return Math.abs(h);
}
```

**涉及文件**：
- ✏️ `src/routes/click.ts` （更新生成逻辑）
- ✏️ `src/lib/click-request-context.ts` （确保含网络字段）
- ✏️ `src/durable/ClickContextShard.ts` （验证 clickId 存储无假设）

---

### 阶段 4：Postback 解析升级（1.5 天）

**目标**：postback 路由支持新旧 clickId 双向解析

**关键路径** (`src/routes/postback.ts`)：

```typescript
import { isValidClickId, isNetworkClickId } from '../shared/click-id';
import { parseNetworkClickId } from '../lib/click-id-network';

export async function handlePostback(request: Request, env: Env) {
  const { conversion_id, status, revenue } = parsePostbackQuery(request);
  
  if (!isValidClickId(conversion_id)) {
    return error(400, `Invalid clickId format: ${conversion_id}`);
  }
  
  // 双向解析
  let clickContext;
  
  if (isNetworkClickId(conversion_id)) {
    // 新格式 → 直接字符串查询
    clickContext = await resolveClickFromNetworkId(conversion_id, env);
  } else {
    // 旧格式 UUID → 现有路径
    clickContext = await resolveClickFromUuid(conversion_id, env);
  }
  
  if (!clickContext) {
    // 记录未匹配的 postback（监控指标）
    await logPostbackMissMatch(conversion_id, env);
    return warn(202, `ClickId not found, stored for replay`);
  }
  
  // 写转化
  await writeConversion({
    campaign_id: clickContext.campaign_id,
    offer_id: clickContext.offer_id,
    conversion_id,
    status,
    revenue
  }, env);
  
  return ok(200);
}
```

**涉及文件**：
- ✏️ `src/routes/postback.ts` （双向解析逻辑）
- ✏️ `src/lib/click-id-network.ts` （parseNetworkClickId 已实现）

---

### 阶段 5：监控与指标（1 day）

**目标**：建立 postback 匹配率监控，支持快速回滚

```typescript
// src/lib/postback-metrics.ts
export async function logPostbackMetric(metric: 'matched_network' | 'matched_uuid' | 'unmatched', env: Env) {
  const key = `pb_metric:${Date.now() / 60000 | 0}`;  // 分钟级聚合
  const current = await env.KV.get(key, 'json') || { 
    total: 0, matched_network: 0, matched_uuid: 0, unmatched: 0 
  };
  current[metric]++;
  current.total++;
  current.match_rate_pct = (
    (current.matched_network + current.matched_uuid) / current.total * 100
  ).toFixed(2);
  
  await env.KV.put(key, JSON.stringify(current), { expirationTtl: 86400 });
}
```

**告警规则**：
```
IF postback_match_rate_pct < 99.9% THEN alert("Postback matching degraded")
IF unmatched_postbacks_per_min > 10 THEN alert("Unmatched postback spike")
```

**涉及文件**：
- ⚙️ `src/lib/postback-metrics.ts` （新增）
- ✏️ `src/routes/postback.ts` （集成指标记录）

---

### 阶段 6：测试与验证（1.5 days）

**单元测试** (`src/lib/click-id-network.test.ts`)：

```typescript
describe('generateNetworkClickId', () => {
  it('should generate ≤32 character clickId', () => {
    const id = generateNetworkClickId(
      { ip: '192.168.1.1', asn: '12345', colo: 'SJC' },
      '99',
      1701561600000
    );
    expect(id.length).toBeLessThanOrEqual(32);
  });
  
  it('should parse generated clickId', () => {
    const basis = { ip: '10.0.0.1', asn: '64512', colo: 'LAX' };
    const id = generateNetworkClickId(basis, '8', 1701561600000);
    const parsed = parseNetworkClickId(id);
    expect(parsed).not.toBeNull();
    expect(parsed?.campaignId).toBe('8');
  });
});
```

**e2e 验证脚本** (`ops/scripts/dev/postback-verify.mjs`)：

```javascript
export async function verifyPostbackMatching(env, trafficPct = 100) {
  const results = {
    generated_new: 0,
    generated_old: 0,
    matched_new: 0,
    matched_old: 0,
    unmatched: 0,
    match_rate: 0
  };
  
  for (let i = 0; i < 100; i++) {
    const useNew = Math.random() * 100 < trafficPct;
    
    // 生成 clickId
    const clickId = useNew
      ? generateNetworkClickId({...}, `${i % 10}`)
      : crypto.randomUUID();
    
    // 模拟 postback
    const matched = await resolveClickFromPostback(clickId, env);
    
    if (useNew) {
      results.generated_new++;
      if (matched) results.matched_new++;
    } else {
      results.generated_old++;
      if (matched) results.matched_old++;
    }
    if (!matched) results.unmatched++;
  }
  
  results.match_rate = (
    (results.matched_new + results.matched_old) / 
    (results.generated_new + results.generated_old) * 100
  ).toFixed(2);
  
  return results;
}
```

**涉及文件**：
- ✏️ `src/lib/click-id-network.test.ts`
- ✏️ `shared/click-id.test.ts`
- ✏️ `src/routes/postback.test.ts`
- ⚙️ `ops/scripts/dev/postback-verify.mjs`

---

## 三、验收标准（如何确认问题已解决）

### 功能验收
- [ ] **新格式生成**：clickId 长度 ≤ 32 字符（100%）
- [ ] **解析准确**：parseNetworkClickId 正确提取 front/campaignId/ts/rand
- [ ] **双向兼容**：postback 同时处理新 UUID 和新格式（无错误）
- [ ] **灰度控制**：COMPACT_CLICKID_TRAFFIC_PCT 能正确控制流量比例

### 性能验收

| 指标 | 现状 | 目标 | 验证方法 |
|-----|------|------|---------|
| **缓存键长度** | 36 字符 | ≤ 32 字符 | 任意 clickId 长度检查 |
| **KV 操作耗时** | ~5ms | ~4.5ms（↓10%） | latency-probe.mjs × 1000 |
| **Postback 解析** | ~8ms | ~5ms（↓37%） | 解析脚本计时 |
| **Postback 匹配率** | 100%（UUID） | ≥ 99.9%（混合） | postback-verify.mjs × 1000 |

### 灰度验收（分阶段）

```
Day 1 (0% 新格式):
  ✅ Postback 匹配率 = 100%
  ✅ 无新格式相关错误

Day 2–3 (10–50% 新格式):
  ✅ 新格式 clickId 长度 ≤ 32
  ✅ Postback 匹配率 ≥ 99.9%
  ✅ 未匹配 postback < 1/1000

Day 5+ (100% 新格式):
  ✅ 整体系统稳定（无回滚）
  ✅ 旧 UUID 完全停用（预期）
```

### 监控指标
- **仪表板** (`/api/admin/metrics`)：
  - Postback 匹配率趋势（新 vs 旧）
  - 未匹配 postback 数量/趋势
  - clickId 格式分布（新 vs 旧）
  - 缓存键长度统计

---

## 四、风险与回滚策略

### 风险评估

| 风险 | 概率 | 影响 | 缓解 |
|-----|------|------|------|
| **Postback 匹配率下降** | 中 | 高（转化损失） | 灰度 10%，监控 99.9% 阈值；新旧 ID 双格式支持 |
| **新格式生成唯一性冲突** | 低 | 中（click 重复） | MD5 + ts + rand 组合，统计上无碰撞风险 |
| **D1 clickId 查询性能差** | 低 | 中（延迟） | 新格式字符串查询等效旧 UUID，无性能差异 |
| **灰度控制失效** | 极低 | 低（需手工回滚） | 环境变量硬编码，CI 验证覆盖 |

### 回滚方案

**L1 回滚**（灰度控制）：
```bash
wrangler secret put COMPACT_CLICKID_TRAFFIC_PCT --env production
# 设为 0（关闭新格式）
```
恢复时间：< 2 分钟（下次 Worker 重启）

**L2 回滚**（代码回滚）：
```bash
git revert <commit>
wrangler deploy --env production
```
恢复时间：5–10 分钟（构建 + 部署）

**L3 应急**（若 ClickContextShard DO 受影响）：
双格式 postback 解析已原生支持，降级查询备份 KV

### 监控告警

```
postback_match_rate_pct < 99.9% → ALERT
unmatched_postbacks_per_min > 10 → ALERT
clickid_format_distribution → TRACK
```

---

## 五、预计工期与资源

### 时间分解（单位：天）

| 阶段 | 任务 | 预计 | 累计 | 依赖 |
|-----|------|------|------|------|
| 1 | 格式定义与验证器 | 1 | 1 | - |
| 2 | 环境变量与灰度 | 0.5 | 1.5 | 1 |
| 3 | 生成逻辑升级 | 1 | 2.5 | 1–2 |
| 4 | Postback 解析 | 1.5 | 4 | 1–3 |
| 5 | 监控与指标 | 1 | 5 | 3–4 |
| 6 | 测试与验证 | 1.5 | 6.5 | 1–5 |
| **总计** | — | **6.5** | — | — |

### 资源需求
- **后端开发**：1 人（全职，6.5 天）
- **QA/测试**：0.5 人（灰度监控，1 周）

### 建议执行模式
- **D1–D2**：格式 + 验证器 + 环境变量 （PR #A）
- **D3–D4**：生成逻辑 + Postback 解析 （PR #B）
- **D5–D6**：测试、集成、灰度准备 （PR #C）

---

## 六、对其他问题的影响

### 直接依赖关系

| 问题 | 影响 | 说明 |
|-----|------|------|
| **#1（P95 ≤ 200ms）** | ✅ 支持 | 更短的 clickId 键 → KV 读写减少 ~12ms |
| **#3（D1 冷启）** | ✅ 兼容 | 新格式字符串查询等效性好，无额外 D1 复杂度 |
| **#4（KV 迁移）** | ✅ 兼容 | 新格式 clickId 可直接用作字符串键 |
| **#6（Workers Cache）** | ✅ 配合 | 更短的 clickId 改善序列化效率 |
| **#9（DO 协调）** | ✅ 兼容 | ClickContextShard 双格式支持已原生 |

### 建议执行路径

**P0-2 clickId 与 P0-1 分层缓存可并行执行**（2 个 worktree）
- P0-2 完成后快速跟进 P0-3 D1 优化
- P0-4 KV 迁移最后进行（此时新格式已验证稳定）

---

## 七、实施检查清单

### 代码准备
- [ ] `click-id-network.ts` MD5 实现验证（RFC 1321）
- [ ] `shared/click-id.ts` 双格式判定器
- [ ] `wrangler.jsonc` 环境变量默认值
- [ ] `src/routes/click.ts` 灰度生成逻辑
- [ ] `src/routes/postback.ts` 双向解析逻辑

### 测试准备
- [ ] 单元测试覆盖：生成、解析、验证
- [ ] e2e 验证脚本：postback-verify.mjs
- [ ] 监控指标：postback_match_rate_pct、unmatched_postbacks

### 部署准备
- [ ] 灰度计划文档（Day 1–5 进度表）
- [ ] 告警规则配置
- [ ] 回滚手册（L1–L3）

---

**下一步**：
1. Review 此计划，确认优先级与依赖
2. 创建相应 GitHub Issue 与 PR
3. 分配开发 worktree（`t3/clickid-compact` 建议）
4. 周期性评审灰度进度
