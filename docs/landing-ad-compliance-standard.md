# 着陆页广告平台合规与高转化固化规范（Ad-Platform Compliance & High-Conversion Standard）

> 本文档为 `keitaro-benchmark-cf` 着陆页体系（模块化模板、静态站点 ZIP、直达/桥接页、智能表单与悬浮组件）的**常驻合规与高转化规范**，并已通过 `shared/landing-compliance-audit.ts` 与 `shared/landing-compliance-audit.test.ts` 固化为自动化 CI 门禁。

---

## 1. 广告平台投放红线总则（防拦截、防投诉、防封号）

适用平台：**Google Ads、Microsoft Ads、Meta Ads、TikTok Ads、Native（Taboola / Outbrain / MGID）、Push/Pop（PropellerAds / RichAds / Zeropark）**，以及 **FTC / GDPR / CCPA** 法规要求。

| 编号 | 红线规则 | 常见封号/拒审原因 | 固化标准 |
| --- | --- | --- | --- |
| **R1** | **禁止薄联盟 / 空壳桥接页（Anti-Thin Affiliate / Bridge Page）** | Google Ads `Bridge Page / Circumventing Systems`、Meta 低质落地页降权 | 至少包含 2 个以上实质性价值模块；`search` 与 `cps` 渠道强制包含 `methodology_author`（E-E-A-T 编辑资质、实测日期、量化权重） |
| **R2** | **首屏身份与广告关系披露（FTC & Non-Official Site）** | 假冒品牌官网（Misrepresentation / Brand Impersonation）、FTC 隐蔽推广处罚 | 强制启用 `trust_header`，明确展示独立评测/媒体名称、验证日期，并写明“独立评测/推广网站，非品牌官网，通过链接购买可能产生佣金且不增加用户费用” |
| **R3** | **法律政策零死链（Interactive Legal Drawers）** | `#privacy` / `#terms` / `#contact` 空锚点导致机审/人工复审判定虚假合规 | `compliance_footer` 强制提供可交互展开的 `Privacy Policy`、`Terms of Use`、`Contact` 内容抽屉（或有效 HTTPS 独立法务页），禁止死链 |
| **R4** | **严禁虚假倒计时与虚假稀缺（Zero Dark Patterns）** | 刷新即重置的倒计时、`Your Spot Is Reserved`、`仅剩1个名额`、`100%保证收益` 触发欺诈/虚假紧迫感封号 | 强制 `countdownEnabled: false`，禁止虚假占位与绝对化收益承诺；改用“人工核验日期 + 透明首期/续费条款”建立信任 |
| **R5** | **移动端非侵入式浮条（Better Ads Standards）** | 首屏立即弹出遮挡底部的悬浮条导致 Google Better Ads 拦截与高跳出投诉 | 启用 `stickyBarEnabled` 时必须 `showAfterScroll: true`，仅在访客滚动阅读后自然出现 |
| **R6** | **原生信息流显式软文标识（Native Advertorial Labeling）** | Taboola / Outbrain / MGID / Meta 判定伪装新闻报道（Fake News / Deceptive Editorial） | `channel: "native"` 页面必须在 `trust_header` 显式标注 `ADVERTORIAL / Sponsored Editorial` |
| **R7** | **金融/加密/贷款类强制风险免责（Financial Services Policy）** | 承诺“零手续费/稳赚”且无非投资建议声明导致金融类账号秒封 | `dark-fintech` 或涉及金融/账户/费率主题时，`compliance_footer` 必须包含“仅供参考、非金融/投资建议、存在风险与适用费率条款”声明 |
| **R8** | **表单收集 PII 强制隐私勾选（GDPR / CCPA Leadgen）** | `smart_form` 收集邮箱/手机号但无明确同意选项，触发隐私投诉与 Meta/Google 拒审 | 含 `email`/联系方式字段的表单必须附带必填隐私同意勾选框，且计算器结果须标注“仅为示例估算，非保证收益” |
| **R9** | **技术调试面板默认隐藏（Zero Debug Leak）** | 向广告审核机器人暴露 Sub ID 调试器、联盟网络检测器导致 `Cloaking / Circumventing` 误判 | 所有调试工具默认不渲染，仅在显式携带 `?debug=1` 时开启 |

---

## 2. 按广告形式与流量渠道的评审矩阵（合规 + 高转化）

| 流量渠道 / 广告形式 | 适用内置模板 | 核心过审防线 | 高转化营销架构 |
| --- | --- | --- | --- |
| **CPS / 深度评测榜单（Google / Bing / SEO / 联盟导购）** | `preset-rehub-topn`<br>`preset-smart-offer-showcase` | `trust_header` + `methodology_author`（E-E-A-T）+ 优缺点平衡 + 首期/续费透明 + 法律抽屉 | 首屏价值主张 → 动态 Sticky Jump TOC → 评分卡 + 优惠码一键复制 → Top N 榜单 → 横向对比表 → VS PK → FAQ（+JSON-LD）→ 智能 Offer-ID 锚定 Sub ID |
| **CPS / 单品折扣与优惠券页** | `preset-repick-corner`<br>`preset-coupon-hub` | 禁用虚假倒计时；标注核验日期、新客适用条件与标准续费价；禁止无正文直接跳链 | 首屏核验徽章 → 核验方法论 → 虚线一键复制优惠码 Offer Box → 替代方案 Top List → 真实反馈 → FAQ 消解续费顾虑 |
| **Search / 竞品词与双品对比（Google Ads / Microsoft Ads）** | `preset-versus-pk` | 明确非官网声明与商标归属声明；客观展示双方优劣与续费差异，避免贬损式虚假陈述 | 居中 VS 对决首屏 → 客观评分权重 → 参数/续费/退款时效逐行 PK → 胜出者详情卡 → FAQ |
| **Search / 极简直达评测页（Google / Meta 高意图词）** | `preset-search-bridge` | 绝不做空壳跳转页：保留轻量但有实质价值的 E-E-A-T + 对比矩阵 + 选型清单 | 极简高信噪比留白 → 30 秒速览对比表 → 关键避坑清单 → FAQ → 清晰主 CTA |
| **Native / 信息流软文预热（Taboola / Outbrain / MGID）** | `preset-native-advertorial` | 顶部强制 `ADVERTORIAL / Sponsored Editorial` 标签；杜绝假新闻排版与夸张医疗/暴富承诺 | 痛点故事引入 → 14 天实测数据证据 → 读者评价 → 文末自然承接 Offer Box → 滚动后温和浮条 |
| **Native / 金融科技与账户对比** | `preset-dark-fintech` | 顶部 Advertorial 披露 + 底部风险与非投资建议免责；禁用“绝对零费率/保本”话术 | 专业深色高对比数据感 → 费率与安全审计维度 → 横向对比矩阵 → 条款透明化 CTA → FAQ |
| **Push / 移动端微漏斗 Quiz（PropellerAds / RichAds / Social）** | `preset-push-quiz` | 补齐 `trust_header`；彻底移除虚假 5 分钟倒计时与“名额已保留”暗模式；浮条滚动后出现 | 移动端单栏首屏 → 15 秒低门槛互动问答 → 诚实匹配推荐结果 → 真实用户短评 → FAQ |
| **Search & Social Leadgen / 智能报价收集** | `preset-leadgen-smart-form` | 计算器结果标注“仅为示例估算”；邮箱字段强制配套 GDPR/CCPA 隐私同意勾选框 | 2 步渐进式低摩擦表单 → 条件分支显隐 → 实时互动估算提升留资意愿 → 证言 + FAQ |

---

## 3. 按着陆页形态的通用验收清单

1. **模块化着陆页（Modular Presets）**：保存或发布前调用 `auditModularLandingCompliance(content, channel)`，确保 `blockers.length === 0`（内置模板强制 `score === 100`，0 blocker / 0 warning）。
2. **托管静态站点（Hosted Site / ZIP）**：
   - 必须通过 `Content-Type`、`Referrer-Policy: no-referrer`、`X-Content-Type-Options: nosniff`、`Cache-Control: private, no-store`（HTML）与 ETag/Edge Cache（静态资源）交付；
   - 页面 HTML 同样遵守 R1–R9（含首屏披露、可访问的 Privacy/Terms/Contact、无暗模式倒计时、无隐藏跳转/Cloaking）。
3. **追踪与归因（Smart Sub ID & CTA Beacon）**：
   - 外链 CTA 统一使用 `rel="noreferrer noopener"` 与安全协议白名单；
   - 多联盟外链通过 Offer-ID 锚定智能注入 Sub ID（如 HasOffers `aff_sub`、Impact `subId1`、Everflow `sub1`、CJ `sid`、Awin `clickref`），不破坏广告平台审核路径。

---

## 4. 自动化门禁（CI Enforcement）

- 审计引擎：`shared/landing-compliance-audit.ts`（Workers、管理后台编辑器与单元测试同构复用）。
- 回归测试：`shared/landing-compliance-audit.test.ts`，在 Vitest CI 中对 `BUILTIN_LANDING_PRESETS` 全量 10 套模板强制校验 `passed === true` 且 `score === 100`。
- 任何新增模板、广告渠道或默认区块变更若引入虚假倒计时、死链法务锚点、缺失披露或薄桥页结构，CI 将直接阻断合入。
