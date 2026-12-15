// help.ts —— 对象线/设置/维护页的站内帮助主题。
// 帮助链接经 HelpPanel 弹层展示本映射内容，落点始终在站内，不指向外部 URL。
// 纯展示数据：不携带任何后端契约，也不改变实体字段形态。

export type HelpTopic =
  | "campaigns"
  | "offers"
  | "landings"
  | "sources"
  | "networks"
  | "domains"
  | "flows"
  | "groups"
  | "settings"
  | "botlists"
  | "system"
  | "privacy"
  | "branding"
  | "appearance"
  | "custom-metrics"
  | "conversion-types"
  | "geo-dbs"
  | "geo-profiles"
  | "archive"
  | "logs"
  | "import";

export interface HelpSection {
  title: string;
  /** Short paragraphs rendered in order inside the help panel. */
  paragraphs: string[];
}

export const HELP_TOPICS: Record<HelpTopic, HelpSection> = {
  campaigns: {
    title: "Campaigns",
    paragraphs: [
      "Create a Campaign, then bind a Flow or a default Offer so eligible clicks have a delivery target.",
      "New Campaigns start as inactive drafts. Open the Campaign and finish configuring its Flows or default Offer before switching the Status to Active.",
      "Use the Lists and click-filtering rules to block or enable incoming traffic by IP/CIDR, country, User-Agent or referrer.",
    ],
  },
  offers: {
    title: "Offers",
    paragraphs: [
      "Offers are the conversion targets that eligible clicks are sent to after routing.",
      "Configure the payout, currency, conversion caps, Countries and redirect/action behaviour per Offer. Delivery obeys the country rules and capacity caps before a click is forwarded.",
      "Offer type values that are not delivered yet (redirect/preload/action) are reserved and disclosed in the editor.",
    ],
  },
  landings: {
    title: "Landing Pages",
    paragraphs: [
      "A local Landing renders your own HTML. Its CTA link uses the {offer} placeholder so the click continues to the chosen Offer.",
      "A redirect Landing points at an external URL using the configured redirect type.",
      "Preload and action Landing types are not active in published Flows and require local or redirect for live delivery.",
    ],
  },
  sources: {
    title: "Traffic Sources",
    paragraphs: [
      "Register a Traffic Source and map its inbound parameters so click metadata is carried through.",
      "Cost model, traffic loss and click filtering are applied per Source.",
    ],
  },
  networks: {
    title: "Affiliate Networks",
    paragraphs: [
      "Affiliate Networks store the postback URL and offer parameters used for outbound callbacks.",
      "Saving the postback URL on the Network only records the reference; outbound postbacks are configured on the Campaign or Traffic Source.",
    ],
  },
  domains: {
    title: "Domains",
    paragraphs: [
      "Add a Domain and make it Cloudflare-attached so it can serve traffic.",
      "The Cloudflare column reports the attach status, Health reports reachability, and the Index page option controls the root behaviour.",
    ],
  },
  flows: {
    title: "Flows",
    paragraphs: [
      "A Flow decides which eligible clicks reach which Offer or Landing page.",
      "Choose Regular (weighted rotation), Default (fallback) or Forced (position priority). Filters select which traffic matches; Monitoring watches availability and can disable the Flow or replace its URL when it stops responding.",
      "The Filters and Monitoring tabs show a count badge of configured rules/tasks.",
    ],
  },
  groups: {
    title: "Groups",
    paragraphs: [
      "Groups name a set of objects so lists can be filtered by group.",
      "Reassigning an object to a Group updates all lists that reference it.",
    ],
  },
  settings: {
    title: "Settings",
    paragraphs: [
      "Main settings hold the global report currency and other default values applied across lists.",
      "Changes are written to the server settings and invalidate cached lists.",
    ],
  },
  botlists: {
    title: "Bot lists",
    paragraphs: [
      "Click filtering lists block or enable incoming campaign clicks by IP/CIDR, country, User-Agent or referrer.",
      "The same rules are also available in a Campaign's Lists tab.",
    ],
  },
  system: {
    title: "System settings",
    paragraphs: ["System settings cover deployment-level behaviour that applies across the whole instance."],
  },
  privacy: {
    title: "Privacy",
    paragraphs: [
      "Privacy controls manage tracking cookies and data collection.",
      "Turning data collection off stops visitor context from being persisted.",
    ],
  },
  branding: {
    title: "Branding",
    paragraphs: ["Branding controls the logo and accent surface shown to end users."],
  },
  appearance: {
    title: "Appearance",
    paragraphs: [
      "Appearance sets the theme (system/light/soft/dark) and accent colour.",
      "Preferences are saved per browser (localStorage) and do not touch server settings.",
    ],
  },
  "custom-metrics": {
    title: "Custom metrics",
    paragraphs: ["Define custom metrics that are derived from tracked fields and become available in reports."],
  },
  "conversion-types": {
    title: "Conversion types",
    paragraphs: [
      "Define the conversion types used by postback callbacks and their resulting statuses.",
      "These values stay in sync with the click-side normalization.",
    ],
  },
  "geo-dbs": {
    title: "Geo DBs",
    paragraphs: [
      "Review the country/GEO database information used for geo targeting.",
      "Geo data itself is provided by Cloudflare at the edge and is read-only here.",
    ],
  },
  "geo-profiles": {
    title: "Geo profiles",
    paragraphs: ["Group countries into named regions so Flow filters and geo targeting can match them as one unit."],
  },
  archive: {
    title: "Archive",
    paragraphs: [
      "Archived objects are kept here instead of being deleted.",
      "Restore an object to bring it back, or use Delete all archive to permanently remove every archived object.",
    ],
  },
  logs: {
    title: "Logs",
    paragraphs: ["Inspect rollup and maintenance logs for clicks, conversions and system activity."],
  },
  import: {
    title: "Import conversions",
    paragraphs: [
      "Paste 10–50 rows directly (Tab from Excel, comma or semicolon CSV) or upload a CSV/TSV file. Required columns are Click ID / Sub ID and Revenue; Conversion ID is optional and derived automatically when omitted. The sample format on the page shows all optional fields.",
      "Money columns are plain numbers (negative values are allowed for rejected clawbacks). Currency defaults to USD. Excel workbooks can be copied and pasted as cells, or saved as CSV UTF-8 first.",
      "Import is idempotent by Conversion ID, so re-running the same file only skips existing rows. Files larger than 200 rows are sent in chunks.",
    ],
  },
};

/** Header 帮助菜单入口（按常见任务分组，点击直达对应站内帮助主题）。 */
export const HELP_MENU: Array<{ topic: HelpTopic; label: string }> = [
  { topic: "campaigns", label: "Campaigns" },
  { topic: "offers", label: "Offers" },
  { topic: "landings", label: "Landing pages" },
  { topic: "flows", label: "Flows" },
  { topic: "sources", label: "Traffic sources" },
  { topic: "networks", label: "Affiliate networks" },
  { topic: "domains", label: "Domains" },
  { topic: "settings", label: "Settings" },
  { topic: "custom-metrics", label: "Custom metrics" },
  { topic: "conversion-types", label: "Conversion types" },
  { topic: "geo-profiles", label: "Geo profiles" },
  { topic: "archive", label: "Archive" },
  { topic: "logs", label: "Logs" },
  { topic: "import", label: "Import conversions" },
];

const ENTITY_HELP_TOPIC: Record<string, HelpTopic> = {
  campaigns: "campaigns",
  offers: "offers",
  landings: "landings",
  sources: "sources",
  networks: "networks",
  domains: "domains",
  flows: "flows",
  groups: "groups",
};

/** Map an entity list/editor name to its in-app help topic. */
export function entityHelpTopic(name: string): HelpTopic {
  return ENTITY_HELP_TOPIC[name] ?? "settings";
}
