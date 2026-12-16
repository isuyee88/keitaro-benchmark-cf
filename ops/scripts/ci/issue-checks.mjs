// issue-checks.mjs —— #151 per-issue 验收清单（数据；runner 见 verify-issue.mjs）。
// 登记规则（§12「脚本随功能交付」）：
//   1) 只登记「已交付到 main 且测试已存在」的 Issue——没有对应脚本的指标视为未验收能力；
//   2) check.kind：unit = vitest -t 子串（匹配全名 file > describe > it）；
//      e2e = playwright --grep（需 --e2e / workflow e2e job，先 build）；script = 仓内 npm script；
//   3) 未交付 Issue（#106/#108 部分/#136–#148）随其 PR 交付时补 entry；
//      #133（#104-S2，PR #150 已合 main 0729bef）、#134（#104-S3）与 #105 已登记。
//   4) cmd 前缀白名单 npx/npm/node（结构自检 verify-issue.test.mjs 强制）。

export const ISSUE_CHECKS = {
  140: {
    title: "对象指标：Network 聚合与 sale/lead/rejected 真值化",
    checks: [
      {
        name: "真实 SQLite 报表与 Network 归属集成",
        kind: "unit",
        cmd: ["npx", "vitest", "run", "src/routes/object-report.integration.test.ts", "-t", "#140"],
      },
      {
        name: "前端计数归一与列契约",
        kind: "unit",
        cmd: ["npx", "vitest", "run", "web/src/lib/report-metrics.test.ts", "-t", "#140"],
      },
      {
        name: "对象列与过滤汇总",
        kind: "e2e",
        cmd: ["npx", "playwright", "test", "e2e/object-line.spec.ts", "--grep", "#140"],
      },
      {
        name: "Create report 类型计数",
        kind: "e2e",
        cmd: ["npx", "playwright", "test", "e2e/reports.spec.ts", "--grep", "#140"],
      },
    ],
  },
  9: {
    title: "Campaign 黑白名单：KV 快照 + 点击侧闸门 + fail-open（F7）",
    checks: [
      {
        name: "点击侧拦截/优先级/fail-open",
        kind: "unit",
        cmd: ["npx", "vitest", "run", "src/routes/click.test.ts", "-t", "F7 #9"],
      },
      {
        name: "黑白名单校验并入 KV 快照",
        kind: "unit",
        cmd: ["npx", "vitest", "run", "src/routes/admin.test.ts", "-t", "F7 #9"],
      },
      {
        name: "Lists 结构化编辑 UI",
        kind: "e2e",
        cmd: ["npx", "playwright", "test", "e2e/object-line.spec.ts", "--grep", "F7 #9"],
      },
    ],
  },
  14: {
    title: "自定义指标：公式白名单校验 + 变更审计 + 行级求值",
    checks: [
      {
        name: "公式白名单 400 + 设置审计",
        kind: "unit",
        cmd: ["npx", "vitest", "run", "src/routes/settings.test.ts", "-t", "#14"],
      },
      {
        name: "非法公式本地拦截 + 行级求值",
        kind: "e2e",
        cmd: ["npx", "playwright", "test", "e2e/settings.spec.ts", "--grep", "#14"],
      },
    ],
  },
  22: {
    title: "Groups：创建/对象分配/列表过滤 + 批量分配（#23）",
    checks: [
      {
        name: "Groups 写入与归属",
        kind: "unit",
        cmd: ["npx", "vitest", "run", "src/routes/admin.test.ts", "-t", "#22"],
      },
      { name: "批量分配 Group", kind: "unit", cmd: ["npx", "vitest", "run", "src/routes/admin.test.ts", "-t", "#23"] },
      {
        name: "Groups UI 流 + 批量动作条",
        kind: "e2e",
        cmd: ["npx", "playwright", "test", "e2e/object-line.spec.ts", "--grep", "#2[23]"],
      },
    ],
  },
  24: {
    title: "服务端分页：白名单排序/过滤/总数同源",
    checks: [
      {
        name: "admin 路由分页/排序 400",
        kind: "unit",
        cmd: ["npx", "vitest", "run", "src/routes/admin.test.ts", "-t", "#24"],
      },
      {
        name: "listEntity 分页/过滤/总数",
        kind: "unit",
        cmd: ["npx", "vitest", "run", "src/lib/entities.test.ts", "-t", "#24"],
      },
    ],
  },
  30: {
    title: "点击采集：source/sub_id 别名、bot 判定、隐私开关",
    checks: [
      {
        name: "别名/bot/privacy 7 例",
        kind: "unit",
        cmd: ["npx", "vitest", "run", "src/routes/click.test.ts", "-t", "#30"],
      },
    ],
  },
  35: {
    title: "Clicks 日志：服务端排序/分页/参数校验",
    checks: [
      {
        name: "排序白名单 + until 窗口 + 400",
        kind: "unit",
        cmd: ["npx", "vitest", "run", "src/routes/clicks.test.ts", "-t", "#35"],
      },
      {
        name: "UI 排序交互（含翻页重置）",
        kind: "e2e",
        cmd: ["npx", "playwright", "test", "e2e/click-log.spec.ts", "--grep", "#35"],
      },
    ],
  },
  49: {
    title: "转化状态机：postback 写库前校验 + 合法流转",
    checks: [
      {
        name: "状态机流转校验",
        kind: "unit",
        cmd: ["npx", "vitest", "run", "src/routes/postback.test.ts", "-t", "#49"],
      },
      {
        name: "isLegalTransition 纯函数",
        kind: "unit",
        cmd: ["npx", "vitest", "run", "src/lib/report.test.ts", "-t", "#49"],
      },
    ],
  },
  60: {
    title: "对象表 id 整数自增 + 迁移链完整性（schema_version 锚点）",
    checks: [
      {
        name: "insertEntity 省略 id/序列化",
        kind: "unit",
        cmd: ["npx", "vitest", "run", "src/lib/entities.test.ts", "-t", "#60"],
      },
      {
        name: "迁移链 schema_version/索引",
        kind: "unit",
        cmd: ["npx", "vitest", "run", "src/lib/indexes.test.ts", "-t", "schema_version"],
      },
    ],
  },
  81: {
    title: "前端 bundle 预算（check:bundle 越界即红）",
    checks: [{ name: "npm run check:bundle", kind: "script", cmd: ["npm", "run", "check:bundle"] }],
  },
  101: {
    title: "Flow Forced/Regular/Default 三层决策 + isDefault 三态收敛",
    checks: [
      { name: "三层决策", kind: "unit", cmd: ["npx", "vitest", "run", "src/routes/click.test.ts", "-t", "#101"] },
      {
        name: "toFlowConfig 三态收敛",
        kind: "unit",
        cmd: ["npx", "vitest", "run", "src/lib/flow-config.test.ts", "-t", "isDefault"],
      },
    ],
  },
  102: {
    title: "Flow Filters 求值器（Keitaro IS/IS NOT + AND/OR）+ 结构化编辑 UI",
    checks: [
      { name: "求值器语义", kind: "unit", cmd: ["npx", "vitest", "run", "src/routes/click.test.ts", "-t", "#102"] },
      {
        name: "Filters 结构化行编辑",
        kind: "e2e",
        cmd: ["npx", "playwright", "test", "e2e/object-fields.spec.ts", "--grep", "#73"],
      },
    ],
  },
  103: {
    title: "Regular 组按 campaign.flow_rotation 档位抽签（sequential/random/weighted）",
    checks: [
      { name: "三档位抽签语义", kind: "unit", cmd: ["npx", "vitest", "run", "src/routes/click.test.ts", "-t", "#103"] },
    ],
  },
  104: {
    title: "#104-S1 Flow 多行 rotation（flow_schema_rows 行级分流）",
    checks: [
      {
        name: "行级加权抽行/回退链",
        kind: "unit",
        cmd: ["npx", "vitest", "run", "src/routes/click.test.ts", "-t", "104-S1"],
      },
      {
        name: "多行编辑保存回读 UI",
        kind: "e2e",
        cmd: ["npx", "playwright", "test", "e2e/object-fields.spec.ts", "--grep", "104-S1"],
      },
    ],
  },
  // #133（#104-S2 Direct URL，PR #150 已合 main 0729bef）：P1-3 修复——
  // #151 验收标准第 1 条点名 `verify-issue.mjs 133` 全绿。
  133: {
    title: "#104-S2 Flow Direct URL（direct_url 列 + 点击侧直达 302 + rows 互斥）",
    checks: [
      {
        name: "直达 302/回退/collect_clicks/脏快照",
        kind: "unit",
        cmd: ["npx", "vitest", "run", "src/routes/click.test.ts", "-t", "directUrl"],
      },
      {
        name: "direct_url 入库/互斥 400（POST+PUT）",
        kind: "unit",
        cmd: ["npx", "vitest", "run", "src/routes/admin.test.ts", "-t", "#104-S2"],
      },
      {
        name: "toFlowConfig directUrl 归一",
        kind: "unit",
        cmd: ["npx", "vitest", "run", "src/lib/flow-config.test.ts", "-t", "directUrl"],
      },
      {
        name: "保存回读 + rows 互斥 UI",
        kind: "e2e",
        cmd: ["npx", "playwright", "test", "e2e/object-fields.spec.ts", "--grep", "104-S2"],
      },
    ],
  },
  134: {
    title: "#104-S3 Flow Action（action_type/action_payload 列 + 点击侧内容分支）",
    checks: [
      {
        name: "内容分支/404/do_nothing/collect_clicks/脏快照界外值",
        kind: "unit",
        cmd: ["npx", "vitest", "run", "src/routes/click.test.ts", "-t", "action"],
      },
      {
        name: "action_type 入库 + payload 上限",
        kind: "unit",
        cmd: ["npx", "vitest", "run", "src/routes/admin.test.ts", "-t", "#104-S3"],
      },
      {
        name: "toFlowConfig actionType 界外收敛",
        kind: "unit",
        cmd: ["npx", "vitest", "run", "src/lib/flow-config.test.ts", "-t", "action"],
      },
      {
        name: "Action 类型与 payload 保存回读",
        kind: "e2e",
        cmd: ["npx", "playwright", "test", "e2e/object-fields.spec.ts", "--grep", "104-S3"],
      },
    ],
  },
  105: {
    title: "#105 Campaign Flows 面板：运营列（Weight/Position/Status/Clicks·UC）+ 行级 Edit/Clone/Archive",
    checks: [
      {
        name: "运营列 + 行级 Edit/Clone/Archive",
        kind: "e2e",
        cmd: ["npx", "playwright", "test", "e2e/object-line.spec.ts", "--grep", "105"],
      },
    ],
  },
  // #158（PR 待合）：#153 检查/写入分离的 TOCTOU 收口——守卫 UPDATE + 守卫 INSERT 双向原子互斥。
  158: {
    title: "direct_url×rows 互斥原子化（并发交错终态不并存；#153/#104-S2 回归）",
    checks: [
      {
        name: "并发交错双向 + 败者 400",
        kind: "unit",
        cmd: ["npx", "vitest", "run", "src/routes/admin.test.ts", "-t", "#158"],
      },
      {
        name: "互斥回归（POST+PUT 快路径）",
        kind: "unit",
        cmd: ["npx", "vitest", "run", "src/routes/admin.test.ts", "-t", "#104-S2"],
      },
    ],
  },
  // #106-S1（S2 cron/action 执行待用户裁决后另登记）：任务 CRUD + 执行器求值 + 手动 Run。
  106: {
    title: "#106-S1 Flow Monitoring：任务 CRUD + 条件求值 + 手动 Run（S1）",
    checks: [
      {
        name: "执行器：Target 解析 + 四条件求值 + 落库",
        kind: "unit",
        cmd: ["npx", "vitest", "run", "src/lib/monitoring.test.ts", "-t", "#106-S1"],
      },
      {
        name: "嵌套路由 CRUD/Run + zod 交叉校验",
        kind: "unit",
        cmd: ["npx", "vitest", "run", "src/routes/admin.test.ts", "-t", "#106-S1"],
      },
      {
        name: "Monitoring 面板 UI 契约",
        kind: "e2e",
        cmd: ["npx", "playwright", "test", "e2e/object-fields.spec.ts", "--grep", "106-S1"],
      },
    ],
  },
  107: {
    title: "flow.collect_clicks=0：跳转照常、不写 AE",
    checks: [
      {
        name: "选中不采集 flow",
        kind: "unit",
        cmd: ["npx", "vitest", "run", "src/routes/click.test.ts", "-t", "#107"],
      },
    ],
  },
  120: {
    title: "custom 日期区间入 URL（since/until 持久化；随 #47/#53 range 入 URL 用例回归）",
    checks: [
      {
        name: "range 入 URL：预设/刷新/非法回退",
        kind: "e2e",
        cmd: ["npx", "playwright", "test", "e2e/reports.spec.ts", "--grep", "range 入 URL"],
      },
    ],
  },
  135: {
    title: "#135 Campaign 配置→点击→出站闭环：cost/uniqueness + tracking 开关与 parameters 映射",
    checks: [
      {
        name: "cost 折算与快照：cpc/cpa/fixed 原值、cpm /1000、cost_auto 参数优先、KV 旧快照回退默认",
        kind: "unit",
        cmd: ["npx", "vitest", "run", "src/routes/click.test.ts", "-t", "#135"],
      },
      {
        name: "UniqueShard TTL/bind 维度：cookies_ttl 覆盖默认 30min、bind_visitors s/sl/slo 键隔离",
        kind: "unit",
        cmd: ["npx", "vitest", "run", "src/routes/UniqueShard.test.ts", "-t", "#135"],
      },
      {
        name: "Campaign 配置快照与 tracking/parameters 出站 URL 映射",
        kind: "unit",
        cmd: [
          "npx",
          "vitest",
          "run",
          "src/lib/campaign-config.test.ts",
          "src/lib/click-url.test.ts",
          "src/routes/click.test.ts",
          "-t",
          "tracking|参数映射",
        ],
      },
    ],
  },
  136: {
    title: "Click filtering lists: explicit campaign filtering scope and existing save contract",
    checks: [
      {
        name: "Campaign click filtering rule evaluation",
        kind: "unit",
        cmd: ["npx", "vitest", "run", "src/lib/list-rules.test.ts", "-t", "isBlocked"],
      },
      {
        name: "Campaign click filtering editor validation",
        kind: "unit",
        cmd: ["npx", "vitest", "run", "web/src/lib/lists.test.ts", "-t", "campaignListsInvalid"],
      },
      {
        name: "Navigation, scope explanation and stateful component save/read-back",
        kind: "e2e",
        cmd: ["npx", "playwright", "test", "e2e/object-line.spec.ts", "--grep", "#136"],
      },
    ],
  },
  137: {
    title: "Postback inbound and outbound conversion flow",
    checks: [
      {
        name: "outbound URL construction, statuses, and target precedence",
        kind: "unit",
        cmd: ["npx", "vitest", "run", "src/lib/postback-outbound.test.ts", "-t", "buildPostbackRequests"],
      },
      {
        name: "inbound alias and conversion persistence",
        kind: "unit",
        cmd: ["npx", "vitest", "run", "src/routes/postback.test.ts", "-t", "payout alias"],
      },
      {
        name: "GET query aliases and conversion date",
        kind: "unit",
        cmd: ["npx", "vitest", "run", "src/routes/postback.test.ts", "-t", "GET query aliases"],
      },
      {
        name: "form-encoded inbound status training",
        kind: "unit",
        cmd: ["npx", "vitest", "run", "src/routes/postback.test.ts", "-t", "reads training parameters"],
      },
      {
        name: "configured aliases reject invalid dates",
        kind: "unit",
        cmd: ["npx", "vitest", "run", "src/routes/postback.test.ts", "-t", "configured postback aliases"],
      },
      {
        name: "trained status mapping preserves the original partner value",
        kind: "unit",
        cmd: ["npx", "vitest", "run", "src/routes/postback.test.ts", "-t", "trained statuses"],
      },
      {
        name: "route integration, retries, and outbound audit records",
        kind: "integration",
        cmd: ["npx", "vitest", "run", "src/routes/postback.integration.test.ts", "-t", "Postback outbound integration"],
      },
      {
        name: "conversion import queues callbacks only for new rows",
        kind: "integration",
        cmd: [
          "npx",
          "vitest",
          "run",
          "src/routes/conversions.test.ts",
          "-t",
          "queues and immediately sends outbound callbacks",
        ],
      },
      {
        name: "durable queue transaction, retries, and lease recovery",
        kind: "unit",
        cmd: ["npx", "vitest", "run", "src/lib/postback-outbox.test.ts", "-t", "durable postback outbox"],
      },
      {
        name: "atomic status transition guard rejects stale callbacks",
        kind: "unit",
        cmd: ["npx", "vitest", "run", "src/lib/postback-outbox.test.ts", "-t", "status transition that became illegal"],
      },
      {
        name: "minute queue consumer preserves the hourly rollup schedule",
        kind: "unit",
        cmd: ["npx", "vitest", "run", "src/cron.test.ts", "-t", "scheduled worker tasks"],
      },
      {
        name: "Postback aliases UI saves to settings",
        kind: "e2e",
        cmd: ["npx", "playwright", "test", "e2e/settings.spec.ts", "--grep", "#137"],
      },
    ],
  },
  161: {
    title: "Unicode-safe truncation for cloned campaign flow names",
    checks: [
      {
        name: "Clone payload truncation preserves Unicode code points",
        kind: "e2e",
        cmd: ["npx", "playwright", "test", "e2e/object-line.spec.ts", "--grep", "#161"],
      },
    ],
  },
  163: {
    title: "Archived flow writes are inert and direct_url conflicts retain their status under row races",
    checks: [
      {
        name: "Archived rows remain unchanged and concurrent row cleanup is classified correctly",
        kind: "unit",
        cmd: ["npx", "vitest", "run", "src/routes/admin.test.ts", "-t", "#163"],
      },
    ],
  },
  174: {
    title: "UniqueShard concurrent first-hit coordination",
    checks: [
      {
        name: "Same-key bursts, expiry, failure recovery, and independent bind keys",
        kind: "unit",
        cmd: ["npx", "vitest", "run", "src/routes/UniqueShard.test.ts", "-t", "#135 UniqueShard"],
      },
    ],
  },
  138: {
    title: "Flow Filters 全量补齐：per-row IS NOT（__negate）+ limit_clicks + offer_selection（批次 2 PR-1）",
    checks: [
      {
        name: "求值器 __negate/limit_clicks/AE 计数/offer_selection 快照",
        kind: "unit",
        cmd: ["npx", "vitest", "run", "src/routes/click.test.ts", "-t", "#138"],
      },
      {
        name: "flowSchema filters __negate + offer_selection 枚举",
        kind: "unit",
        cmd: ["npx", "vitest", "run", "src/lib/entities.test.ts", "-t", "#138"],
      },
      {
        name: "Filters 行级 IS/IS NOT UI（reject 路径 + 回显）+ 新类型小写键保存",
        kind: "e2e",
        cmd: ["npx", "playwright", "test", "e2e/object-fields.spec.ts", "--grep", "#138|Flow 编辑器"],
      },
    ],
  },
  142: {
    title: "Country 过滤器 Insert from a list（geo profile 预置展开进 values）",
    checks: [
      {
        name: "geo profiles 预置 14 条 + ISO2 值域",
        kind: "unit",
        cmd: ["npx", "vitest", "run", "src/routes/settings.test.ts", "-t", "#142"],
      },
      {
        name: "Insert from a list 展开/并集保存",
        kind: "e2e",
        cmd: ["npx", "playwright", "test", "e2e/object-fields.spec.ts", "--grep", "#142"],
      },
    ],
  },
  139: {
    title: "Schema/API 对齐 epic（0029）：#139 面一 + #135/#143/#144/#147 存储面——共用层 read-back",
    checks: [
      {
        name: "后端 read-back：offers/campaigns/landings/domains 新字段真写/更新真/400",
        kind: "unit",
        cmd: ["npx", "vitest", "run", "src/routes/admin.test.ts", "-t", "#schema-alignment"],
      },
      {
        name: "迁移链 1.28.0 锚点（0030 追加）",
        kind: "unit",
        cmd: ["npx", "vitest", "run", "src/lib/indexes.test.ts", "-t", "1.28.0"],
      },
      {
        name: "编辑器新字段 UI（提交 body 含新字段）",
        kind: "e2e",
        cmd: ["npx", "playwright", "test", "e2e/object-fields.spec.ts", "--grep", "schema-alignment"],
      },
    ],
  },
  1641: {
    title: "Mantine UI 区块升级：KPI/Web Vitals、日志详情 Drawer、空态/异常态与样式一致性",
    checks: [
      {
        name: "Step 1：UI blocks 隔离层与主题令牌基线",
        kind: "unit",
        cmd: ["npx", "vitest", "run", "web/src/lib/ui-blocks/baseline.test.ts", "-t", "#1641"],
      },
      {
        name: "Step 2：KPI 格式化/环比极性与趋势摘要聚合",
        kind: "unit",
        cmd: ["npx", "vitest", "run", "web/src/lib/ui-blocks/kpiStat.test.ts", "-t", "#1641"],
      },
      {
        name: "Steps 2/5：UI blocks 组件（KpiStatCard / EmptyOrErrorState）",
        kind: "unit",
        cmd: ["npx", "vitest", "run", "web/src/lib/ui-blocks/ui-blocks.test.ts", "-t", "#1641"],
      },
      {
        name: "Step 2：Web Vitals 卡片模型与安全兜底",
        kind: "unit",
        cmd: ["npx", "vitest", "run", "web/src/lib/ui-blocks/kpi-webperf.test.ts", "-t", "#1641"],
      },
      {
        name: "Step 2：Trends 30 天/所选区间摘要（只求和可加指标）",
        kind: "unit",
        cmd: ["npx", "vitest", "run", "web/src/lib/ui-blocks/trends-summary.test.ts", "-t", "#1641"],
      },
      {
        name: "Step 4：日志详情右侧 Drawer 的语义/焦点/长内容契约",
        kind: "unit",
        cmd: ["npx", "vitest", "run", "web/src/lib/detail-drawer-render.test.ts", "-t", "#1641"],
      },
      {
        name: "Step 4：嵌套浮层（MultiSelect）Esc 让出决策",
        kind: "unit",
        cmd: ["npx", "vitest", "run", "web/src/lib/dialog-layer.test.ts", "-t", "#1641"],
      },
      {
        name: "Step 5：报表错误态与空态分离 + 重置筛选",
        kind: "unit",
        cmd: ["npx", "vitest", "run", "web/src/lib/report-view-state.test.ts", "-t", "#1641"],
      },
      {
        name: "Steps 3/5：日志长文本截断与完整值入口",
        kind: "unit",
        cmd: ["npx", "vitest", "run", "web/src/lib/log-cell-truncation.test.ts", "-t", "#1641"],
      },
      {
        name: "Steps 4/5：系统日志安全错误与详情 Drawer",
        kind: "unit",
        cmd: ["npx", "vitest", "run", "web/src/lib/system-log-errors.test.ts", "-t", "#1641"],
      },
      {
        name: "样式统一性：创建按钮尺寸、列控件图标与安全错误文案",
        kind: "unit",
        cmd: ["npx", "vitest", "run", "web/src/lib/style-uniformity-1641.test.ts", "-t", "#1641"],
      },
      {
        name: "E2E：Dashboard Web Vitals 卡片与 Trends 摘要（1280/390）",
        kind: "e2e",
        cmd: ["npx", "playwright", "test", "--project=peripheral", "e2e/ui-1641-acceptance.spec.ts", "--grep", "#1641"],
      },
      {
        name: "E2E：FilterDialog MultiSelect 嵌套 Esc 保留草稿",
        kind: "e2e",
        cmd: ["npx", "playwright", "test", "--project=audit", "e2e/overlay-contract.spec.ts", "--grep", "MultiSelect"],
      },
      {
        name: "E2E：日志详情 Drawer（行点击/键盘/焦点）",
        kind: "e2e",
        cmd: [
          "npx",
          "playwright",
          "test",
          "--project=peripheral",
          "e2e/log-details.spec.ts",
          "--grep",
          "row.click.and.keyboard",
        ],
      },
      {
        name: "E2E：日志详情 390px 视口与可访问性",
        kind: "e2e",
        cmd: ["npx", "playwright", "test", "--project=peripheral", "e2e/log-details.spec.ts", "--grep", "390px"],
      },
      {
        name: "E2E：系统日志详情右侧 Drawer + Escape 焦点归还",
        kind: "e2e",
        cmd: [
          "npx",
          "playwright",
          "test",
          "--project=peripheral",
          "e2e/maintenance-pagination.spec.ts",
          "--grep",
          "drawer",
        ],
      },
      {
        name: "E2E：移动端 7 个 KPI 卡片换行零横溢",
        kind: "e2e",
        cmd: ["npx", "playwright", "test", "--project=audit", "e2e/mobile.spec.ts", "--grep", "dashboard.KPIs"],
      },
      {
        name: "E2E：Trends 工具栏 1280px 单行与控件可达",
        kind: "e2e",
        cmd: ["npx", "playwright", "test", "--project=audit", "e2e/trends-toolbar.spec.ts", "--grep", "1280px"],
      },
      {
        name: "E2E：Create Report 0 行明确空态",
        kind: "e2e",
        cmd: [
          "npx",
          "playwright",
          "test",
          "--project=peripheral",
          "e2e/create-report-page-state.spec.ts",
          "--grep",
          "明确空态",
        ],
      },
    ],
  },
};

/** 展示顺序（数字升序）；与 ISSUE_CHECKS keys 的一致性由 verify-issue.test.mjs 断言。 */
export const ISSUE_CHECKS_ORDER = Object.keys(ISSUE_CHECKS).sort((a, b) => Number(a) - Number(b));
