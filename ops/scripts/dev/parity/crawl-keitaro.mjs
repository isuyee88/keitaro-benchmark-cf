// crawl-keitaro.mjs —— 逐页采集对标站点（demo.keitaro.io 公共 demo，admin/demo）全路由语料。
// 用法：node ops/scripts/dev/parity/crawl-keitaro.mjs   （需 Edge/Chrome --remote-debugging-port=9222）
// 输出：tmp/parity-corpus/keitaro/<slug>.{png,json,txt,console.json} + index.json
// 只读：不保存/删除 demo 数据；hash 路由每页 reload 复位，避免 modal 残留。
import { crawlSite } from "./parity-crawl-lib.mjs";

const ROUTES = [
  ["dashboard", "dashboard/"],
  ["campaigns", "campaigns/"],
  ["campaign-new", "campaigns/create"],
  ["landings", "landings/"],
  ["networks", "affiliate_networks/"],
  ["offers", "offers/"],
  ["sources", "traffic_sources/"],
  ["reports-create", "reports/build"],
  ["reports-clicks", "clicks/log"],
  ["reports-conversions", "conversions/log"],
  ["reports-exported", "reports/exported"],
  ["trends", "trends"],
  ["domains", "domains"],
  ["users", "users"],
  ["settings-main", "settings/main"],
  ["settings-bots", "settings/bots"],
  ["settings-system", "settings/system"],
  ["settings-privacy", "settings/privacy"],
  ["settings-branding", "settings/branding"],
  ["custom-metrics", "custom_metrics"],
  ["conversion-types", "conversion_types"],
  ["maintenance-geo-dbs", "geo_dbs/"],
  ["maintenance-geo-profiles", "geo_profiles"],
  ["maintenance-logs", "logs"],
  ["maintenance-archive", "archive"],
  ["integrations", "integrations"],
];

crawlSite({
  name: "keitaro",
  routes: ROUTES,
  out: process.env.KEI_OUT || "tmp/parity-corpus/keitaro",
  login: "https://demo.keitaro.io/admin/?login=admin&password=demo",
  reload: false,
  viewport: { width: 1440, height: 900 }, // 与 ours 对齐（交叉验证缺口修复：原窗口 ~1699）
  makeUrl: (r) => "https://demo.keitaro.io/admin/#!/" + r,
}).catch((e) => {
  console.error("[keitaro] fatal", e.message);
  process.exit(1);
});
