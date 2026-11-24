// field-help.ts —— 编辑器字段文案分级（label / hint 常驻一行 / help 进 "?" 气泡），中英双语。
// 独立命名空间 fieldHelp，用 addResourceBundle 注册，不改共享 locales/*.json。
import i18n from "./i18n";

interface FieldText {
  label?: string;
  /** 常驻输入框下沿：只放一行内、关乎如何填写的信息。 */
  hint?: string;
  /** "?" 气泡：解释性说明。 */
  help?: string;
}
type Bundle = Record<string, Record<string, FieldText>>;

const enUS: Bundle = {
  campaigns: {
    state: { help: "Save new campaigns as inactive drafts. Activate once a Flow or default Offer is configured." },
    domain_id: { label: "Domain" },
    default_offer_id: {
      label: "Default offer",
      help: "Fallback only. Landing/Offer mode resolves the rotation row Offer, then the Flow default Offer, then this one. Direct URL, Action and independent pools are run by the selected Flow.",
    },
    cost_model: {
      help: "Cost is recorded per click in the report currency. cpm divides Cost by 1000; cpc/cpa/fixed use it per click. Clicks judged as bots can be excluded from cost in global bot settings.",
    },
    cost_auto: { help: "When enabled, an incoming 'cost' alias parameter overrides the static Cost for each click." },
    cookies_ttl: {
      hint: "Seconds. Leave blank for 24 hours.",
      help: "Visitor binding uses a sliding expiry.",
    },
    bind_visitors: {
      help: "Keeps returning visitors on the same path: s = Flow, sl = Flow + Landing, slo = Flow + Landing + Offer. Requires tracking cookies and data collection; resets when this setting or Cookies TTL changes. Target eligibility and Offer caps still apply.",
    },
    token: { help: "Kept for existing API records. Manage Click API credentials in the Click API section." },
    parameters: { label: "Parameters" },
    s2s_postbacks: { label: "S2S postbacks" },
    send_se_referrer: { help: "Pass the search engine referrer to the Offer as se_referrer." },
    use_title_as_keyword: { help: "Use the landing page <title> as the keyword when none is supplied." },
    send_query_params: {
      help: "Forward allowed incoming query parameters to the Offer. Attribution parameters are managed automatically.",
    },
    bot_policy: {
      label: "Bot policy",
      help: "How clicks judged as bots are handled: Off does nothing; Tag only records the verdict; Block returns 403; Redirect sends to the Bot redirect URL; 404 returns not found.",
    },
    bot_min_verdict: {
      label: "Minimum verdict",
      help: "Minimum bot verdict that triggers this policy. Confirmed reacts only to high-confidence bots; Suspected also reacts to weaker signals.",
    },
    bot_redirect: {
      label: "Bot redirect URL",
      hint: "Only used when Bot policy is Redirect; must be an http(s) URL.",
    },
  },
};

const zhCN: Bundle = {
  campaigns: {
    state: { label: "状态", help: "新活动先保存为 inactive 草稿；配置有效的 Flow 或默认 Offer 后再启用。" },
    domain_id: { label: "域名" },
    alias: { label: "别名" },
    group_name: { label: "分组" },
    default_source_id: { label: "流量来源" },
    flow_rotation: { label: "Flow 轮换" },
    cost_model: {
      label: "成本模式",
      help: "成本按点击以报表币种记录。cpm 将 Cost 除以 1000；cpc/cpa/fixed 按每次点击计。被判定为 Bot 的点击可在全局 Bot 设置中排除成本。",
    },
    cost: { label: "成本" },
    cost_auto: { label: "自动成本", help: "启用后，入站的 cost 别名参数会覆盖每次点击的固定 Cost。" },
    cookies_ttl: { label: "Cookies 有效期", hint: "单位秒，留空为 24 小时。", help: "访客绑定采用滑动过期。" },
    bind_visitors: {
      label: "绑定访客",
      help: "让回访访客走同一路径：s = Flow，sl = Flow + 落地页，slo = Flow + 落地页 + Offer。需开启跟踪 Cookie 与数据采集；修改本项或 Cookies 有效期后重置。目标可用性与 Offer 上限仍然生效。",
    },
    token: { label: "旧版令牌（兼容）", help: "为已有 API 记录保留。Click API 凭据请在 Click API 区域管理。" },
    default_offer_id: {
      label: "默认 Offer",
      help: "仅作兜底：Landing/Offer 模式按轮换行 Offer → Flow 默认 Offer → 此处选择解析。Direct URL、Action 和独立池由所选 Flow 执行。",
    },
    parameters: { label: "参数" },
    s2s_postbacks: { label: "S2S 回传" },
    notes: { label: "备注" },
    send_se_referrer: { label: "传递 se_referrer", help: "将搜索引擎来源以 se_referrer 传给 Offer。" },
    use_title_as_keyword: { label: "用 <title> 作关键词", help: "未提供关键词时，使用落地页 <title> 作为关键词。" },
    send_query_params: { label: "透传查询参数", help: "将允许的入站查询参数转发给 Offer；归因参数由系统自动管理。" },
    bot_policy: {
      label: "Bot 策略",
      help: "被判定为 Bot 的点击如何处理：Off 不处理；Tag only 仅记录判定；Block 返回 403；Redirect 跳转到 Bot 重定向 URL；404 返回未找到。",
    },
    bot_min_verdict: {
      label: "最低判定",
      help: "触发该策略的最低 Bot 判定。Confirmed 仅响应高置信 Bot；Suspected 也会响应较弱信号。",
    },
    bot_redirect: {
      label: "Bot 重定向 URL",
      hint: "仅当 Bot 策略为 Redirect 时使用；必须是 http(s) URL。",
    },
  },
};

i18n.addResourceBundle("en-US", "fieldHelp", enUS, true, false);
i18n.addResourceBundle("zh-CN", "fieldHelp", zhCN, true, false);

/** 取字段文案：当前语言 → en-US → 原配置 label/helpText（未知 entity/key 原样回退）。 */
export function fieldText(
  entity: string,
  key: string,
  fallback: { label: string; helpText?: string },
  language: string = i18n.language,
): Required<Pick<FieldText, "label">> & FieldText {
  const pick = (lng: string) => (lng === "zh-CN" ? zhCN : lng === "en-US" ? enUS : undefined)?.[entity]?.[key];
  const own = pick(language) ?? {};
  const en = pick("en-US") ?? {};
  const label = own.label ?? en.label ?? fallback.label;
  const hint = own.hint ?? en.hint;
  const help = own.help ?? en.help ?? (hint ? undefined : fallback.helpText);
  return { label, hint, help };
}
