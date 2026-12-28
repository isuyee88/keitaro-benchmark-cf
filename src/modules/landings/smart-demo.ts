/**
 * @module src/modules/landings/smart-demo
 * Serves the ad-policy-compliant modular review landing page (`/lp/smart-offer-demo`)
 * with smart affiliate Sub ID detection and Offer-ID-anchored click injection.
 * Technical Sub ID inspector is hidden by default and only rendered when `?debug=1`.
 */
import type { Env } from "../../types";
import { BUILTIN_LANDING_PRESETS } from "../../../shared/landing-presets";
import { injectSubIdAfterOfferId } from "../../../shared/smart-subid";
import { assembleBuiltInModularLandingHtml } from "../../lib/landing-template-assembler";
import { applyDomainLegalMacros } from "../../lib/legal-pages";
import { injectEdgeBootstrapScript, prepareLandingEdgeSession } from "../../lib/landing-edge-session";
import { loadAliasRuntimeSettings, recordAliasClickAe } from "../../lib/landing-alias-ae";

const DEMO_PRESET_ID = "preset-smart-offer-showcase";
const SAFE_CLICK_ID_RE = /^[A-Za-z0-9._-]{1,128}$/;

function extractInboundClickId(url: URL): string | null {
  const raw = url.searchParams.get("click_id") || url.searchParams.get("subid") || url.searchParams.get("cid") || "";
  const trimmed = raw.trim();
  return SAFE_CLICK_ID_RE.test(trimmed) ? trimmed : null;
}

function prehydrateOfferLinksWithSubId(html: string, clickId: string): string {
  return html.replace(/href="(https?:\/\/[^"]+)"/gi, (_full, encodedHref: string) => {
    const rawHref = encodedHref.replaceAll("&amp;", "&");
    const injected = injectSubIdAfterOfferId(rawHref, clickId, { placement: "after_offer_id" });
    const escaped = injected.url.replaceAll("&", "&amp;").replaceAll('"', "&quot;");
    return `href="${escaped}" data-matched-network="${injected.match.networkId}" data-subid-param="${injected.match.subIdParam}"`;
  });
}

function buildInteractiveInspectorSnippet(): string {
  return [
    '<section class="mod-block" id="smart-subid-inspector" style="border:2px dashed #009755;background:#f0fdf4;padding:16px;border-radius:12px;margin-top:20px">',
    '<h2 style="margin:0 0 8px;font-size:18px;color:#065f46">Smart Offer Link &amp; Sub ID 实时检测器 (Debug Mode)</h2>',
    '<p style="margin:0 0 12px;font-size:13px;color:#047857">当前会话 Sub ID：<code id="tc-live-cid" style="background:#dcfce7;padding:2px 6px;border-radius:4px">loading...</code>（支持 URL 传入 <code>?click_id=你的SubID</code>）</p>',
    '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px">',
    '<input id="tc-test-url" type="url" value="https://track.hasoffers.com/aff_c?offer_id=88421&amp;aff_id=4012&amp;source=demo" style="flex:1;min-width:240px;padding:8px 10px;border:1px solid #86efac;border-radius:6px;font-family:monospace;font-size:12px" />',
    '<button type="button" id="tc-test-btn" style="background:#009755;color:#fff;border:0;border-radius:6px;padding:8px 14px;font-weight:600;cursor:pointer">智能匹配并生成 Offer Link</button>',
    "</div>",
    '<div id="tc-test-out" style="font-size:12px;font-family:monospace;word-break:break-all;color:#064e3b"></div>',
    "</section>",
    "<script>(function(){function run(){var api=window.__tcSmartTrack;if(!api)return;var cid=api.getClickId();var el=document.getElementById('tc-live-cid');if(el)el.textContent=cid;var inp=document.getElementById('tc-test-url');var out=document.getElementById('tc-test-out');function evalUrl(){if(!inp||!out)return;var r=api.rewriteOfferUrl(inp.value);out.textContent=r?('['+r.match.name+' · '+r.match.param+(r.after?(' 紧跟 '+r.after+' 后'):'')+'] -> '+r.url):'请输入有效的 http(s) Offer URL';}var btn=document.getElementById('tc-test-btn');if(btn)btn.addEventListener('click',evalUrl);if(inp)inp.addEventListener('input',evalUrl);evalUrl();}if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',run);else run();})();</script>",
  ].join("");
}

/**
 * Renders the live modular review landing page with smart affiliate Sub ID injection.
 * Only appends the interactive Sub ID debug panel when `?debug=1` is requested.
 */
export async function renderSmartOfferDemoLanding(
  requestUrl: string,
  env?: Partial<Env>,
  request?: Request,
): Promise<Response> {
  const preset = BUILTIN_LANDING_PRESETS.find((p) => p.id === DEMO_PRESET_ID);
  if (!preset) {
    return new Response("demo preset unavailable", { status: 404 });
  }
  const parsedUrl = new URL(requestUrl);
  const inboundClickId = extractInboundClickId(parsedUrl);
  const showDebugInspector = parsedUrl.searchParams.get("debug") === "1";
  const defaultTarget = "https://track.hasoffers.com/aff_c?offer_id=88421&aff_id=4012&source=demo";
  const assembled = await assembleBuiltInModularLandingHtml(preset.content, defaultTarget);
  if (!assembled) {
    return new Response("failed to assemble demo landing", { status: 500 });
  }
  const session = await prepareLandingEdgeSession(env, request, {
    landingId: "smart-offer-demo",
    campaignId: null,
  });
  const effectiveClickId = inboundClickId ?? session.clickId;
  if (env?.CLICK_AE && request) {
    const entry = session.attr.entry;
    await recordAliasClickAe(
      env as Env,
      {
        id: "smart-offer-demo",
        campaign_id: entry.campaignId ?? null,
        alias: "smart-offer-demo",
        clickId: effectiveClickId,
        vid: session.vid,
        trail: session.attr.trail.map((h) => h.lid),
        inheritedCampaignId: entry.campaignId,
        inheritedSourceId: entry.sourceId,
        inheritedSubIds: [entry.sub1 ?? "", entry.sub2 ?? "", entry.sub3 ?? ""],
      },
      "demo",
      request,
      loadAliasRuntimeSettings(env as Env),
    );
  }
  let html = inboundClickId ? prehydrateOfferLinksWithSubId(assembled, inboundClickId) : assembled;
  html = applyDomainLegalMacros(html, parsedUrl.host);
  html = injectEdgeBootstrapScript(html, effectiveClickId, session.ctaSig);
  if (showDebugInspector) {
    const inspector = buildInteractiveInspectorSnippet();
    html = /<\/main>/i.test(html) ? html.replace(/<\/main>/i, `${inspector}</main>`) : `${html}${inspector}`;
  }
  const headers = new Headers({
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "private, no-store",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
  });
  for (const cookie of session.setCookies) headers.append("Set-Cookie", cookie);
  return new Response(html, { status: 200, headers });
}
