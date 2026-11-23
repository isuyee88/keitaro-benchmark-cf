# Keitaro核心业务手动验证清单 — 2026-11-23

## 目标
逐项验证7大核心业务维度，对标Keitaro能力，记录实际功能状态与差距。

---

## 维度1：联盟平台集成 ⏳

### Keitaro能力
- MaxConv API集成（已同步191源/48联盟）
- ShareASale/CJ/ClickBank对接
- 自动拉取Offer数据
- S2S Postback配置

### 验证步骤
1. 访问 `https://p.isuyee.com/settings` 或集成管理页
2. 查找"Integrations" / "联盟平台" / "Network"相关入口
3. 记录已支持的平台列表
4. 测试MaxConv集成是否可用（已知已同步）

### 验证结果
- [ ] 找到集成管理入口
- [ ] MaxConv: ☐ 可用 ☐ 不可用
- [ ] ShareASale: ☐ 可用 ☐ 不可用  
- [ ] CJ: ☐ 可用 ☐ 不可用
- [ ] ClickBank: ☐ 可用 ☐ 不可用
- [ ] 其他平台: _______________

**差距**: _______________

---

## 维度2：流量投放平台Pixel集成 ⏳

### Keitaro能力
- Facebook Pixel
- Google Analytics / Google Ads转化
- TikTok Pixel
- 自定义Pixel脚本注入

### 验证步骤
1. 创建或编辑一个Campaign
2. 查找Pixel配置区域（通常在Campaign设置或Landing Page设置）
3. 测试添加Facebook Pixel ID

### 验证结果
- [ ] 找到Pixel配置入口
- [ ] Facebook Pixel: ☐ 支持 ☐ 不支持
- [ ] Google转化: ☐ 支持 ☐ 不支持
- [ ] TikTok Pixel: ☐ 支持 ☐ 不支持
- [ ] 自定义脚本: ☐ 支持 ☐ 不支持

**差距**: _______________

---

## 维度3：Offer创建管理 ⏳

### Keitaro能力
- 单个/批量创建Offer
- CSV批量导入
- A/B测试分配权重
- Offer归档/克隆
- 批量编辑（标签/状态/payout）

### 验证步骤
1. 访问 `https://p.isuyee.com/offers`
2. 测试创建新Offer
3. 选择多个Offer，查看批量操作选项
4. 查找导入/导出功能

### 验证结果
- [ ] 单个创建: ☐ 可用 ☐ 不可用
- [ ] 批量选择: ☐ 可用 ☐ 不可用
- [ ] 批量编辑: ☐ 可用 ☐ 不可用
- [ ] CSV导入: ☐ 可用 ☐ 不可用
- [ ] A/B测试: ☐ 可用 ☐ 不可用
- [ ] 克隆功能: ☐ 可用 ☐ 不可用

**差距**: _______________

---

## 维度4：点击过滤与分流 ⏳

### Keitaro能力
- 地理定向（国家/城市/ISP）
- 设备过滤（桌面/移动/平板/OS/浏览器）
- IP黑白名单
- User-Agent过滤
- 语言/时间/SubID过滤
- 自定义规则组合（AND/OR逻辑）

### 验证步骤
1. 创建或编辑一个Flow
2. 添加路由规则（Rule）
3. 记录可用的过滤维度
4. 测试规则优先级和组合

### 验证结果
- [ ] 地理定向: ☐ 国家 ☐ 城市 ☐ ISP
- [ ] 设备过滤: ☐ 桌面/移动 ☐ OS ☐ 浏览器
- [ ] IP黑白名单: ☐ 可用 ☐ 不可用
- [ ] UA过滤: ☐ 可用 ☐ 不可用
- [ ] 语言: ☐ 可用 ☐ 不可用
- [ ] 时间段: ☐ 可用 ☐ 不可用
- [ ] SubID: ☐ 可用 ☐ 不可用
- [ ] AND/OR逻辑: ☐ 可用 ☐ 不可用

**差距**: _______________

---

## 维度5：BOT流量识别 ⏳

### Keitaro能力
- IP信誉检查
- 行为分析（点击速度/鼠标轨迹）
- 指纹识别
- 已知BOT UA库

### Cloudflare增强能力
- `request.cf.botManagement.score` (0-100)
- `request.cf.asn` (ISP识别)
- `request.cf.clientTrustScore` (1-100)
- `request.cf.tlsVersion`
- `request.cf.httpProtocol`

### 验证步骤
1. 检查Worker代码 `src/index.ts` 中 `request.cf` 使用情况
2. 查看Click Log是否记录BOT判定字段
3. 测试BOT流量过滤规则

### 验证结果（代码审计）
- [ ] `request.cf.botManagement`: ☐ 已用 ☐ 未用
- [ ] `request.cf.asn`: ☐ 已用 ☐ 未用
- [ ] `request.cf.clientTrustScore`: ☐ 已用 ☐ 未用
- [ ] `request.cf.tlsVersion`: ☐ 已用 ☐ 未用
- [ ] `request.cf.country`: ☐ 已用 ☐ 未用
- [ ] `request.cf.colo`: ☐ 已用 ☐ 未用

**UI验证**:
- [ ] Click Log显示BOT分数: ☐ 是 ☐ 否
- [ ] Flow规则可过滤BOT: ☐ 是 ☐ 否

**差距**: _______________

---

## 维度6：多维报表查询 ⏳

### Keitaro能力
- 任意维度组合（Campaign/Source/Country/Device/Landing/Offer）
- 实时更新（<10秒延迟）
- 分组/排序/过滤
- 导出CSV/Excel
- 自定义列显示
- 查询性能：<3秒（千万级数据）

### 验证步骤
1. 访问 `https://p.isuyee.com/reports`
2. 添加3个维度分组（例如：Campaign + Country + Device）
3. 记录查询响应时间
4. 测试行内展开/收起
5. 测试导出功能

### 验证结果
- [ ] 可选维度数量: ___ 个
- [ ] 最多同时分组: ___ 个
- [ ] 查询时间（3维度）: ___ ms
- [ ] 行内展开: ☐ 可用 ☐ 不可用
- [ ] 导出CSV: ☐ 可用 ☐ 不可用
- [ ] 自定义列: ☐ 可用 ☐ 不可用
- [ ] 实时更新: ☐ 可用 ☐ 不可用

**性能对比**:
- 我们: ___ ms
- Keitaro: ~1500-2500ms (已知基线)

**差距**: _______________

---

## 维度7：转化归因S2S ⏳

### Keitaro能力
- Postback URL配置（全局/Campaign级）
- 宏替换（{clickid}/{payout}/{status}等）
- 重试机制（失败自动重试3次）
- Postback日志查看
- 多个Postback并发
- Status映射（pending/approved/rejected）

### 验证步骤
1. 访问 `https://p.isuyee.com/settings/postback` 或Campaign设置
2. 配置测试Postback URL
3. 触发一个转化，观察Postback发送
4. 检查Postback日志

### 验证结果
- [ ] Postback配置入口: ☐ 找到 ☐ 未找到
- [ ] 支持宏替换: ☐ 是 ☐ 否（哪些宏: _______________）
- [ ] 重试机制: ☐ 有 ☐ 无
- [ ] Postback日志: ☐ 可查看 ☐ 不可查看
- [ ] 多Postback: ☐ 支持 ☐ 不支持
- [ ] Status映射: ☐ 支持 ☐ 不支持

**差距**: _______________

---

## 性能指标验证 ⏳

### 点击302跳转性能

**目标**: p95 < 300ms, p50 < 150ms

**验证步骤**:
1. 创建测试Campaign，获取跟踪链接
2. 运行性能测试：`node ops/scripts/parity/click-302-perf.mjs <tracking_url> 100`
3. 记录p50/p95/p99

**验证结果**:
- 跟踪链接: _______________
- p50: ___ ms ☐ ✅<150ms ☐ ❌≥150ms
- p95: ___ ms ☐ ✅<300ms ☐ ❌≥300ms
- p99: ___ ms

**差距**: _______________

### Lighthouse性能

**当前**: Performance 56, Accessibility 96, Best Practices 81, SEO 82

**目标**: 全部≥90

**优化项**:
- [ ] TBT降低（1,420ms → <200ms）
- [ ] LCP优化（3.2s → <2.5s）
- [ ] Speed Index（5.8s → <3.4s）
- [ ] Best Practices修复（81 → 90）
- [ ] SEO优化（82 → 90）

---

## 主题与国际化验证 ⏳

### 主题切换

**验证步骤**:
1. 点击主题切换器
2. 验证图标变化动效
3. 测试5个档位（auto/light/soft-light/dark/high-contrast-dark）
4. 测试3个主色系（blue/green/violet）

**验证结果**:
- [ ] 图标变换动效: ☐ 有 ☐ 无
- [ ] 5档位切换流畅: ☐ 是 ☐ 否
- [ ] 3主色系生效: ☐ 是 ☐ 否
- [ ] 移动端正常: ☐ 是 ☐ 否

### 语言切换

**当前进度**: 1/234文件（Dashboard.tsx）

**验证步骤**:
1. 切换到英文
2. 检查所有页面是否有硬编码中文残留
3. 测试移动端语言切换

**验证结果**:
- [ ] Dashboard中英文完整: ☐ 是 ☐ 否
- [ ] 其他页面有硬编码: ☐ 是(___个) ☐ 否
- [ ] 移动端正常: ☐ 是 ☐ 否

---

## 总结

### 完成度统计

| 维度 | 状态 | 差距描述 |
|------|------|---------|
| 1. 联盟平台 | ☐ ✅ ☐ ⚠️ ☐ ❌ | _______________ |
| 2. 流量Pixel | ☐ ✅ ☐ ⚠️ ☐ ❌ | _______________ |
| 3. Offer管理 | ☐ ✅ ☐ ⚠️ ☐ ❌ | _______________ |
| 4. 点击分流 | ☐ ✅ ☐ ⚠️ ☐ ❌ | _______________ |
| 5. BOT识别 | ☐ ✅ ☐ ⚠️ ☐ ❌ | _______________ |
| 6. 报表查询 | ☐ ✅ ☐ ⚠️ ☐ ❌ | _______________ |
| 7. S2S归因 | ☐ ✅ ☐ ⚠️ ☐ ❌ | _______________ |

### P0阻断项

- [ ] Performance < 90 (当前56)
- [ ] 点击302 p95 ≥ 300ms (未测)
- [ ] 核心业务功能缺失（上表标记❌的项）
- [ ] 主题切换图标动效未验证
- [ ] i18n覆盖率 < 100% (当前0.4%)

### 下一步行动

1. **立即**: 手动完成本清单7大维度验证（预计1-2小时）
2. **今日**: 修复302性能测试脚本 + 实测
3. **本周**: 性能优化Sprint（TBT/LCP/Speed Index）
4. **下周**: 补齐功能差距TOP 3项

---

**验证人**: _______________  
**验证日期**: 2026-11-23  
**耗时**: ___ 小时
