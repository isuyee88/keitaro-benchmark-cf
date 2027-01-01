/**
 * builtin-templates.ts —— 开箱即用的去敏行业标准 Traffic Source / Affiliate Network 模板库。
 *
 * 规则：
 * 1. 严禁包含任何个人账号、邮箱（`@`）、私有工作区 ID 或重复名称。
 * 2. 仅包含公开行业标准参数/占位符/Postback 结构，作为 D1 `app_settings('templates')`
 *    未配置或为空时的默认回退真源。
 */
import type { NetworkTemplate, SourceTemplate, Templates } from "./settings";

type SlotTuple = [key: string, parameter: string, placeholder: string, label: string, role?: string | null];

function buildSource(id: string, name: string, tokenString: string, rawSlots: SlotTuple[]): SourceTemplate {
  return {
    id,
    name,
    transMode: "redirect",
    tokenString,
    slots: rawSlots.map(([key, parameter, placeholder, label, role = null]) => ({
      key,
      parameter,
      placeholder,
      label,
      role,
      enabled: true,
    })),
    basedOn: [name],
  };
}

function buildNetwork(
  id: string,
  name: string,
  clidParam: string,
  suffix: string,
  holder: Partial<NetworkTemplate["postbackHolder"]>,
): NetworkTemplate {
  return {
    id,
    name,
    preferMethod: "s2s",
    autoClickId: { enable: true, suffix, clidParam },
    postbackHolder: {
      clid: holder.clid ?? null,
      payout: holder.payout ?? null,
      currency: holder.currency ?? null,
      txid: holder.txid ?? null,
      event: holder.event ?? null,
      status: holder.status ?? null,
      uri: holder.uri ?? null,
    },
    basedOn: [name],
  };
}

export const BUILTIN_SOURCE_TEMPLATES: readonly SourceTemplate[] = [
  buildSource(
    "propellerads",
    "PropellerAds",
    "external_id=${SUBID}&cost=${COST}&zone_id={zoneid}&campaign_id={campaignid}&banner_id={bannerid}",
    [
      ["src_clid", "external_id", "${SUBID}", "External ID", "click_id"],
      ["cost", "cost", "${COST}", "Cost", "cost"],
      ["t1", "zone_id", "{zoneid}", "Zone ID"],
      ["t2", "campaign_id", "{campaignid}", "Campaign ID"],
      ["t3", "banner_id", "{bannerid}", "Banner ID"],
      ["t4", "os", "{os}", "OS"],
      ["t5", "country", "{country}", "Country"],
    ],
  ),
  buildSource("zeropark", "Zeropark", "cid={cid}&cost={cost}&target={target}&source={source}&keyword={keyword}", [
    ["src_clid", "cid", "{cid}", "Click ID", "click_id"],
    ["cost", "cost", "{cost}", "Cost", "cost"],
    ["t1", "target", "{target}", "Target ID"],
    ["t2", "source", "{source}", "Source ID"],
    ["t3", "keyword", "{keyword}", "Keyword"],
    ["t4", "campaign_id", "{campaign_id}", "Campaign ID"],
  ]),
  buildSource(
    "activerevenue",
    "ActiveRevenue",
    "click_id={click_id}&cost={bid}&zone={pub_id}&campaign={campaign_id}&creative={creative_id}",
    [
      ["src_clid", "click_id", "{click_id}", "Click ID", "click_id"],
      ["cost", "cost", "{bid}", "Cost", "cost"],
      ["t1", "zone", "{pub_id}", "Publisher / Zone"],
      ["t2", "campaign", "{campaign_id}", "Campaign ID"],
      ["t3", "creative", "{creative_id}", "Creative ID"],
      ["t4", "keyword", "{keyword}", "Keyword"],
    ],
  ),
  buildSource("trillion", "Trillion", "cost=$CPV&subid=$SUBID&keyword=$KEYWORD&referrer=$REFERRER", [
    ["cost", "cost", "$CPV", "Cost (CPV)", "cost"],
    ["t1", "subid", "$SUBID", "SubID (Placement)"],
    ["t2", "keyword", "$KEYWORD", "Keyword / RON"],
    ["t3", "referrer", "$REFERRER", "Referrer"],
  ]),
  buildSource(
    "oddbytes",
    "OddBytes",
    "external_id={token}&cost={bid}&sub1={targetingDomainId}&sub2={keywordID}&ad_campaign_id={campaignID}&creative_id={creativeName}",
    [
      ["src_clid", "external_id", "{token}", "Click Token", "click_id"],
      ["cost", "cost", "{bid}", "Cost (Bid)", "cost"],
      ["t1", "sub1", "{targetingDomainId}", "Placement Domain ID"],
      ["t2", "sub2", "{keywordID}", "Keyword / Target ID"],
      ["t3", "ad_campaign_id", "{campaignID}", "Campaign ID"],
      ["t4", "creative_id", "{creativeName}", "Creative Name"],
    ],
  ),
  buildSource(
    "popads",
    "PopAds",
    "impression_id=[IMPRESSIONID]&cost=[BID]&site_id=[SITEID]&category=[CATEGORYID]&quality=[QUALITY]",
    [
      ["src_clid", "impression_id", "[IMPRESSIONID]", "Impression ID", "click_id"],
      ["cost", "cost", "[BID]", "Cost", "cost"],
      ["t1", "site_id", "[SITEID]", "Site ID"],
      ["t2", "category", "[CATEGORYID]", "Category ID"],
      ["t3", "quality", "[QUALITY]", "Quality"],
      ["t4", "campaign_id", "[CAMPAIGNID]", "Campaign ID"],
    ],
  ),
  buildSource("popcash", "PopCash", "clickid=[clickid]&cost=[bid]&siteid=[siteid]&cc=[cc]&campaign=[campaignid]", [
    ["src_clid", "clickid", "[clickid]", "Click ID", "click_id"],
    ["cost", "cost", "[bid]", "Cost", "cost"],
    ["t1", "siteid", "[siteid]", "Site ID"],
    ["t2", "cc", "[cc]", "Country"],
    ["t3", "campaign", "[campaignid]", "Campaign ID"],
  ]),
  buildSource(
    "mgid",
    "MGID",
    "click_id={click_id}&cost={cpc}&widget_id={widget_id}&teaser_id={teaser_id}&campaign_id={campaign_id}",
    [
      ["src_clid", "click_id", "{click_id}", "Click ID", "click_id"],
      ["cost", "cost", "{cpc}", "Cost", "cost"],
      ["t1", "widget_id", "{widget_id}", "Widget ID"],
      ["t2", "teaser_id", "{teaser_id}", "Teaser ID"],
      ["t3", "campaign_id", "{campaign_id}", "Campaign ID"],
      ["t4", "source", "{source}", "Source"],
    ],
  ),
  buildSource(
    "taboola",
    "Taboola",
    "click_id={click_id}&site={site}&campaign_id={campaign_id}&campaign_item_id={campaign_item_id}&platform={platform}",
    [
      ["src_clid", "click_id", "{click_id}", "Click ID", "click_id"],
      ["t1", "site", "{site}", "Publisher Site"],
      ["t2", "campaign_id", "{campaign_id}", "Campaign ID"],
      ["t3", "campaign_item_id", "{campaign_item_id}", "Ad Item ID"],
      ["t4", "platform", "{platform}", "Platform"],
      ["t5", "thumbnail", "{thumbnail}", "Thumbnail"],
    ],
  ),
  buildSource(
    "outbrain",
    "Outbrain",
    "ob_click_id={{ob_click_id}}&publisher_id={{publisher_id}}&section_id={{section_id}}&ad_id={{ad_id}}&campaign_id={{campaign_id}}",
    [
      ["src_clid", "ob_click_id", "{{ob_click_id}}", "Outbrain Click ID", "click_id"],
      ["t1", "publisher_id", "{{publisher_id}}", "Publisher ID"],
      ["t2", "section_id", "{{section_id}}", "Section ID"],
      ["t3", "ad_id", "{{ad_id}}", "Ad ID"],
      ["t4", "campaign_id", "{{campaign_id}}", "Campaign ID"],
    ],
  ),
  buildSource(
    "google-ads",
    "Google Ads",
    "gclid={gclid}&utm_campaign={campaignid}&utm_content={creative}&utm_term={keyword}&placement={placement}",
    [
      ["src_clid", "gclid", "{gclid}", "Google Click ID", "click_id"],
      ["t1", "utm_campaign", "{campaignid}", "Campaign ID"],
      ["t2", "utm_content", "{creative}", "Creative ID"],
      ["t3", "utm_term", "{keyword}", "Keyword"],
      ["t4", "placement", "{placement}", "Placement"],
      ["t5", "matchtype", "{matchtype}", "Match Type"],
    ],
  ),
  buildSource(
    "reddit-ads",
    "Reddit Ads",
    "utm_source=reddit&utm_medium=paid_social&campaign_id={{CAMPAIGN_ID}}&adgroup_id={{ADGROUP_ID}}&ad_id={{AD_ID}}&campaign_name={{CAMPAIGN_NAME}}&adgroup_name={{ADGROUP_NAME}}&ad_name={{AD_NAME}}",
    [
      ["src_clid", "rdt_cid", "", "Reddit Click ID (Auto)", "click_id"],
      ["t1", "adgroup_id", "{{ADGROUP_ID}}", "Ad Group ID"],
      ["t2", "adgroup_name", "{{ADGROUP_NAME}}", "Ad Group Name"],
      ["t3", "campaign_id", "{{CAMPAIGN_ID}}", "Campaign ID"],
      ["t4", "ad_id", "{{AD_ID}}", "Ad ID"],
      ["t5", "campaign_name", "{{CAMPAIGN_NAME}}", "Campaign Name"],
      ["t6", "ad_name", "{{AD_NAME}}", "Ad Name"],
    ],
  ),
  buildSource(
    "meta-ads",
    "Meta Ads",
    "fbclid={fbclid}&ad_id={{ad.id}}&adset_id={{adset.id}}&campaign_id={{campaign.id}}&placement={{placement}}",
    [
      ["src_clid", "fbclid", "{fbclid}", "Meta Click ID", "click_id"],
      ["t1", "ad_id", "{{ad.id}}", "Ad ID"],
      ["t2", "adset_id", "{{adset.id}}", "Ad Set ID"],
      ["t3", "campaign_id", "{{campaign.id}}", "Campaign ID"],
      ["t4", "placement", "{{placement}}", "Placement"],
      ["t5", "site_source_name", "{{site_source_name}}", "Platform"],
    ],
  ),
  buildSource(
    "tiktok-ads",
    "TikTok Ads",
    "ttclid=__CLICKID__&campaign_id=__CAMPAIGN_ID__&adgroup_id=__AID__&ad_id=__CID__&placement=__PLACEMENT__",
    [
      ["src_clid", "ttclid", "__CLICKID__", "TikTok Click ID", "click_id"],
      ["t1", "campaign_id", "__CAMPAIGN_ID__", "Campaign ID"],
      ["t2", "adgroup_id", "__AID__", "Ad Group ID"],
      ["t3", "ad_id", "__CID__", "Ad ID"],
      ["t4", "placement", "__PLACEMENT__", "Placement"],
      ["t5", "creative_id", "__CSITE__", "Site / App"],
    ],
  ),
  buildSource(
    "microsoft-ads",
    "Microsoft Ads",
    "msclkid={msclkid}&campaign_id={CampaignId}&ad_id={AdId}&keyword={Keyword:default}&matchtype={MatchType}",
    [
      ["src_clid", "msclkid", "{msclkid}", "Microsoft Click ID", "click_id"],
      ["t1", "campaign_id", "{CampaignId}", "Campaign ID"],
      ["t2", "ad_id", "{AdId}", "Ad ID"],
      ["t3", "keyword", "{Keyword:default}", "Keyword"],
      ["t4", "matchtype", "{MatchType}", "Match Type"],
    ],
  ),
  buildSource(
    "richads",
    "RichAds",
    "click_id=[CLICK_ID]&cost=[CPV_PRICE]&site_id=[SITE_ID]&campaign_id=[CAMPAIGN_ID]&creative_id=[CREATIVE_ID]",
    [
      ["src_clid", "click_id", "[CLICK_ID]", "Click ID", "click_id"],
      ["cost", "cost", "[CPV_PRICE]", "Cost", "cost"],
      ["t1", "site_id", "[SITE_ID]", "Site / Publisher ID"],
      ["t2", "campaign_id", "[CAMPAIGN_ID]", "Campaign ID"],
      ["t3", "creative_id", "[CREATIVE_ID]", "Creative ID"],
    ],
  ),
];

export const BUILTIN_NETWORK_TEMPLATES: readonly NetworkTemplate[] = [
  buildNetwork("generic-s2s", "Generic S2S", "subid", "subid={click_id}", {
    clid: "{subid}",
    payout: "{payout}",
    currency: "{currency}",
    txid: "{txid}",
    event: "{event}",
    status: "{status}",
  }),
  buildNetwork("clickbank", "ClickBank", "tid", "tid={click_id}", {
    clid: "{tid}",
    payout: "{amount}",
    currency: "{currency}",
    txid: "{receipt}",
    status: "{type}",
  }),
  buildNetwork("maxbounty", "MaxBounty", "s2", "s2={click_id}", {
    clid: "#S2#",
    payout: "#RATE#",
    currency: "USD",
    txid: "#OFFID#",
  }),
  buildNetwork("admitad", "Admitad", "subid", "subid={click_id}", {
    clid: "[[[subid]]]",
    payout: "[[[payment_sum]]]",
    currency: "[[[currency]]]",
    txid: "[[[order_id]]]",
    event: "[[[action]]]",
    status: "[[[payment_status]]]",
  }),
  buildNetwork("cj-affiliate", "CJ Affiliate", "sid", "sid={click_id}", {
    clid: "{sid}",
    payout: "{commissionAmount}",
    currency: "{currency}",
    txid: "{orderId}",
    status: "{actionStatus}",
  }),
  buildNetwork("impact", "Impact", "subId1", "subId1={click_id}", {
    clid: "{SubId1}",
    payout: "{Payout}",
    currency: "{Currency}",
    txid: "{ActionId}",
    event: "{EventTypeName}",
    status: "{State}",
  }),
  buildNetwork("partnerboost", "PartnerBoost", "uid", "uid={click_id}", {
    clid: "[[uid]]",
    payout: "[[sale_comm]]",
    txid: "[[order_id]]",
    status: "[[status]]",
  }),
  buildNetwork("hasoffers-tune", "HasOffers / TUNE", "aff_sub", "aff_sub={click_id}", {
    clid: "{aff_sub}",
    payout: "{payout}",
    currency: "{currency}",
    txid: "{transaction_id}",
    event: "{goal_id}",
    status: "{status}",
  }),
  buildNetwork("affise", "Affise", "clickid", "clickid={click_id}", {
    clid: "{clickid}",
    payout: "{sum}",
    currency: "{currency}",
    txid: "{action_id}",
    event: "{goal}",
    status: "{status}",
  }),
  buildNetwork("everflow", "Everflow", "sub1", "sub1={click_id}", {
    clid: "{sub1}",
    payout: "{payout_amount}",
    currency: "{currency}",
    txid: "{transaction_id}",
    event: "{event_name}",
    status: "{conversion_status}",
  }),
  buildNetwork("rakuten-advertising", "Rakuten Advertising", "u1", "u1={click_id}", {
    clid: "{u1}",
    payout: "{commission}",
    currency: "{currency}",
    txid: "{orderid}",
    status: "{status}",
  }),
  buildNetwork("awin", "Awin", "clickref", "clickref={click_id}", {
    clid: "{clickref}",
    payout: "{commission}",
    currency: "{currency}",
    txid: "{transactionId}",
    status: "{transactionStatus}",
  }),
];

export function cloneBuiltinTemplates(): Templates {
  return {
    sources: BUILTIN_SOURCE_TEMPLATES.map((t) => ({
      ...t,
      slots: t.slots.map((s) => ({ ...s })),
      basedOn: [...t.basedOn],
    })),
    networks: BUILTIN_NETWORK_TEMPLATES.map((t) => ({
      ...t,
      autoClickId: { ...t.autoClickId },
      postbackHolder: { ...t.postbackHolder },
      basedOn: [...t.basedOn],
    })),
  };
}
