#!/usr/bin/env node
/**
 * 查询 Cloudflare Web Analytics (RUM) 昨日（UTC+8 自然日）美国地区真实浏览器性能指标，
 * 并通过飞书 Webhook 发送日报。
 *
 * 环境变量:
 *   CLOUDFLARE_API_TOKEN   (必填) 具备 Account Analytics Read 权限的 CF Token
 *   CLOUDFLARE_ACCOUNT_ID  (可选) 默认 d1215a30b84b673ef0367010b0e78c10
 *   FEISHU_WEBHOOK_URL     (可选) 飞书自定义机器人 Webhook
 *   TARGET_DATE            (可选) 指定统计日期 YYYY-MM-DD（默认取北京时间昨日）
 */

const CF_API_TOKEN = process.env.CLOUDFLARE_API_TOKEN || process.env.CF_API_TOKEN;
const CF_ACCOUNT_ID =
  process.env.CLOUDFLARE_ACCOUNT_ID || process.env.CF_ACCOUNT_ID || "d1215a30b84b673ef0367010b0e78c10";
const FEISHU_WEBHOOK_URL = process.env.FEISHU_WEBHOOK_URL || "";

if (!CF_API_TOKEN) {
  console.error("Missing required env: CLOUDFLARE_API_TOKEN");
  process.exit(1);
}

// 计算北京时间 (UTC+8) 昨日起止时间窗口
function getYesterdayWindowUtc8(overrideDateStr) {
  const offsetMs = 8 * 60 * 60 * 1000;
  let dateLabel = overrideDateStr;
  if (!dateLabel) {
    const nowUtc8 = new Date(Date.now() + offsetMs);
    const yesterdayUtc8 = new Date(nowUtc8.getTime() - 24 * 60 * 60 * 1000);
    dateLabel = yesterdayUtc8.toISOString().slice(0, 10);
  }
  const since = new Date(`${dateLabel}T00:00:00+08:00`);
  const until = new Date(since.getTime() + 24 * 60 * 60 * 1000);
  return { dateLabel, since: since.toISOString(), until: until.toISOString() };
}

const { dateLabel, since, until } = getYesterdayWindowUtc8(process.env.TARGET_DATE);

const query = `
  query GetYesterdayUsWebVitals($accountTag: String!, $since: Time!, $until: Time!) {
    viewer {
      accounts(filter: { accountTag: $accountTag }) {
        summary: rumWebVitalsEventsAdaptiveGroups(
          limit: 1
          filter: { datetime_geq: $since, datetime_lt: $until, countryName: "US", bot: 0 }
        ) {
          count
          quantiles {
            timeToFirstByteP50
            timeToFirstByteP75
            timeToFirstByteP95
            cumulativeLayoutShiftP50
            cumulativeLayoutShiftP75
            cumulativeLayoutShiftP95
            largestContentfulPaintP50
            largestContentfulPaintP75
            largestContentfulPaintP95
            firstContentfulPaintP50
            firstContentfulPaintP75
            interactionToNextPaintP50
            interactionToNextPaintP75
          }
        }
        perf: rumPerformanceEventsAdaptiveGroups(
          limit: 1
          filter: { datetime_geq: $since, datetime_lt: $until, countryName: "US", bot: 0 }
        ) {
          count
          quantiles {
            connectionTimeP50
            tlsTimeP50
            requestTimeP50
            responseTimeP50
            pageLoadTimeP50
            pageLoadTimeP75
          }
        }
        byHost: rumWebVitalsEventsAdaptiveGroups(
          limit: 20
          orderBy: [count_DESC]
          filter: { datetime_geq: $since, datetime_lt: $until, countryName: "US", bot: 0 }
        ) {
          count
          dimensions {
            requestHost
            deviceType
          }
          quantiles {
            timeToFirstByteP50
            timeToFirstByteP75
            cumulativeLayoutShiftP75
            largestContentfulPaintP75
          }
        }
      }
    }
  }
`;

const usToMs = (us) => (typeof us === "number" && us >= 0 ? `${Math.round(us / 1000)}ms` : "—");
const fmtCls = (v) => (typeof v === "number" && v >= 0 ? v.toFixed(3) : "—");

async function fetchCfRum() {
  const res = await fetch("https://api.cloudflare.com/client/v4/graphql", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${CF_API_TOKEN}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      query,
      variables: { accountTag: CF_ACCOUNT_ID, since, until },
    }),
  });
  const json = await res.json();
  if (json.errors?.length) {
    throw new Error("Cloudflare GraphQL Errors: " + JSON.stringify(json.errors));
  }
  return json.data?.viewer?.accounts?.[0] || {};
}

function buildReportText(acct) {
  const s = acct.summary?.[0];
  const p = acct.perf?.[0];
  const hosts = acct.byHost || [];

  if (!s || !s.count) {
    return {
      title: `📊 US 真实浏览器性能日报 (${dateLabel})`,
      markdown: `昨日（${dateLabel} 00:00~24:00 UTC+8）未采集到美国地区真实客户端 RUM 样本。`,
      hasAlert: false,
    };
  }

  const q = s.quantiles;
  const pq = p?.quantiles || {};
  const ttfbP75Ms = Math.round((q.timeToFirstByteP75 || 0) / 1000);
  const clsP75 = q.cumulativeLayoutShiftP75 || 0;
  const hasAlert = ttfbP75Ms > 800 || clsP75 > 0.1;

  const lines = [
    `**统计窗口**：${dateLabel} 00:00 ~ 24:00 (UTC+8) | **有效采样**：${s.count} 次页面加载`,
    ``,
    `**Core Web Vitals (US 真实用户)**`,
    `• **TTFB**：P50 \`${usToMs(q.timeToFirstByteP50)}\` | P75 \`${usToMs(q.timeToFirstByteP75)}\` | P95 \`${usToMs(q.timeToFirstByteP95)}\``,
    `• **CLS**：P50 \`${fmtCls(q.cumulativeLayoutShiftP50)}\` | P75 \`${fmtCls(q.cumulativeLayoutShiftP75)}\` | P95 \`${fmtCls(q.cumulativeLayoutShiftP95)}\``,
    `• **LCP**：P50 \`${usToMs(q.largestContentfulPaintP50)}\` | P75 \`${usToMs(q.largestContentfulPaintP75)}\` | P95 \`${usToMs(q.largestContentfulPaintP95)}\``,
    `• **FCP / INP**：FCP P75 \`${usToMs(q.firstContentfulPaintP75)}\` | INP P75 \`${usToMs(q.interactionToNextPaintP75)}\``,
  ];

  if (p) {
    lines.push(
      ``,
      `**网络耗时拆解 (P50)**：建连 \`${usToMs(pq.connectionTimeP50)}\` · TLS \`${usToMs(pq.tlsTimeP50)}\` · 服务端等待 \`${usToMs(pq.requestTimeP50)}\` · 整页加载 \`${usToMs(pq.pageLoadTimeP50)}\``,
    );
  }

  if (hosts.length) {
    lines.push(``, `**重点域名明细 (P75)**`);
    for (const h of hosts.slice(0, 8)) {
      const hq = h.quantiles;
      lines.push(
        `• \`${h.dimensions.requestHost}\` (${h.dimensions.deviceType}, n=${h.count})：TTFB \`${usToMs(hq.timeToFirstByteP75)}\` | CLS \`${fmtCls(hq.cumulativeLayoutShiftP75)}\` | LCP \`${usToMs(hq.largestContentfulPaintP75)}\``,
      );
    }
  }

  return {
    title: `${hasAlert ? "⚠️" : "📊"} US 真实浏览器性能日报 (${dateLabel})`,
    markdown: lines.join("\n"),
    hasAlert,
  };
}

async function sendFeishu(report) {
  if (!FEISHU_WEBHOOK_URL) {
    console.log("FEISHU_WEBHOOK_URL not configured; skipping webhook push.");
    return;
  }
  const payload = {
    msg_type: "interactive",
    card: {
      header: {
        title: { tag: "plain_text", content: report.title },
        template: report.hasAlert ? "orange" : "blue",
      },
      elements: [
        {
          tag: "div",
          text: { tag: "lark_md", content: report.markdown },
        },
      ],
    },
  };
  const res = await fetch(FEISHU_WEBHOOK_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`Feishu webhook failed (${res.status}): ${text}`);
  }
  console.log("Feishu push response:", text);
}

async function main() {
  const acct = await fetchCfRum();
  const report = buildReportText(acct);
  console.log("=== " + report.title + " ===");
  console.log(report.markdown);
  await sendFeishu(report);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
