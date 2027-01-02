/**
 * landing-telemetry-hook.ts —— 着陆页一次性轻量行为遥测脚本注入器（对接 POST /t/e）。
 *
 * 设计原则：
 * - 单次注入、常规最多 2 次上报：进入时 1 次 pageview（确认真实 JS 执行），离开或点击 CTA 时 1 次合并汇总
 *   （dwellMs / interacted / scrolledOffer1 / lpClicked / maxScrollPct / eventCount）；若先切标签页后回来点 CTA，
 *   补发 1 次独立 `:cta` 事件防止漏记出站点击。
 * - 热路径零同步查库、零 zod/D1 依赖：纯 WebCrypto HMAC-SHA256 签名（< 0.2ms），未配置密钥或非采集流量时静默跳过。
 */
import { signTelemetryClickId } from "./placement-telemetry-sign";

export interface TelemetrySiteIdFields {
  subId1?: string | null;
  subId2?: string | null;
  source?: string | null;
}

export interface InjectLandingTelemetryArgs {
  secret?: string | null;
  clickId?: string | null;
  campaignId?: string | null;
  sourceId?: string | null;
  siteIdFields?: TelemetrySiteIdFields;
  endpoint?: string;
  ttlMs?: number;
  nowMs?: number;
}

export interface SignedTelemetryConfig {
  endpoint: string;
  clickId: string;
  campaignId: string;
  siteId: string;
  sourceId: string;
  sig: string;
  exp: number;
}

const DEFAULT_TTL_MS = 3_600_000;

function cleanId(value: string | null | undefined, maxLen: number): string {
  return typeof value === "string" ? value.trim().slice(0, maxLen) : "";
}

/** 优先取 sub_id_1（对齐 Trillion/OddBytes/PropellerAds/Taboola 等全部内置模板的 placement/site/subid 槽位），回退 sub_id_2、source、unknown。 */
export function resolveTelemetrySiteId(fields?: TelemetrySiteIdFields): string {
  const candidates = [fields?.subId1, fields?.subId2, fields?.source];
  for (const c of candidates) {
    const cleaned = cleanId(c, 128);
    if (cleaned) return cleaned;
  }
  return "unknown";
}

function escapeInlineJson(obj: unknown): string {
  return JSON.stringify(obj).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026");
}

/**
 * 生成一次性注入的 <script data-tc-telemetry="1">：
 * - 加载时发 1 次 pageview；
 * - 内存记录活跃可见停留、最大滚动深度、是否触达核心 CTA/Offer、悬停与微交互事件数；
 * - 通过 event.isTrusted === true 门禁区分真实人类输入与脚本伪造交互（hasHumanInput）；
 * - 捕获 a[href^="tel:"] 拨号意图（call_intent）与 micro_engaged（停留 >=15s && 滚动 >=40% && hasHumanInput）；
 * - 覆盖 /cta/、data-tc-direct、模块化模板 data-lp-cta 及 data-offer-link 全部出站链接；
 * - 点击 CTA 出站或关闭/切后台时发合并 engagement 汇总包；若切后台后返回再点 CTA，补发 1 次 :cta 防止漏记 lpClicked。
 */
export function buildLandingTelemetryScript(config: SignedTelemetryConfig): string {
  const cfgJson = escapeInlineJson(config);
  return `<script data-tc-telemetry="1">(function(){try{var C=${cfgJson};var sentExit=false,sentCta=false,sentTel=false,interacted=false,human=false,sc1=false,maxPct=0,evts=0,dwell=0,visStart=document.visibilityState==="hidden"?0:Date.now(),hoverT=0,zoomed=false,zoomCnt=0;function post(p){var b=JSON.stringify(p);if(navigator.sendBeacon){navigator.sendBeacon(C.endpoint,new Blob([b],{type:"application/json"}));}else if(window.fetch){fetch(C.endpoint,{method:"POST",headers:{"Content-Type":"application/json"},body:b,keepalive:true});}}function base(t,sfx){return{eventId:C.clickId+":"+sfx,clickId:C.clickId,sig:C.sig,exp:C.exp,campaignId:C.campaignId,siteId:C.siteId,sourceId:C.sourceId,eventType:t,ts:Date.now()};}post(base("pageview","pv"));function markInteract(e){if(e&&e.isTrusted===true){human=true;}if(!interacted){interacted=true;}if(evts<999){evts++;}}function markZoom(e){zoomed=true;if(zoomCnt<999){zoomCnt++;}markInteract(e);}function updateScroll(){var h=Math.max(1,document.documentElement.scrollHeight-window.innerHeight);var pct=Math.min(100,Math.max(0,Math.round((window.scrollY/h)*100)));if(pct>maxPct){maxPct=pct;}if(pct>=50){sc1=true;}}window.addEventListener("scroll",function(){markInteract();updateScroll();},{passive:true});["pointerdown","touchstart","keydown"].forEach(function(ev){window.addEventListener(ev,markInteract,{passive:true,capture:true});});if(window.visualViewport){var lastScale=window.visualViewport.scale||1;window.visualViewport.addEventListener("resize",function(){var s=window.visualViewport.scale||1;if(Math.abs(s-lastScale)>=0.05){lastScale=s;markZoom();}},{passive:true});}window.addEventListener("wheel",function(e){if(e.ctrlKey||e.metaKey){markZoom(e);}else if(e&&e.isTrusted===true){human=true;}},{passive:true});window.addEventListener("gesturechange",markZoom,{passive:true});var linkSel='a[href*="/cta/"],a[data-tc-direct],a[data-lp-cta]:not([data-lp-cta="unconfigured"]),a[data-offer-link]';var ctaSel=linkSel+',[data-tc-offer1]';if(window.IntersectionObserver){var target=document.querySelector(ctaSel);if(target){var io=new IntersectionObserver(function(es){if(es.some(function(e){return e.isIntersecting;})){sc1=true;io.disconnect();}},{threshold:0.25});io.observe(target);}}document.addEventListener("pointerenter",function(e){if(e.target&&e.target.closest&&e.target.closest(ctaSel)){hoverT=Date.now();}},true);document.addEventListener("pointerleave",function(e){if(hoverT&&e.target&&e.target.closest&&e.target.closest(ctaSel)){if(Date.now()-hoverT>=500){markInteract(e);}hoverT=0;}},true);function flush(lpClicked){if(lpClicked){if(sentCta){return;}sentCta=true;if(sentExit){var c=base("lp_click","cta");c.interacted=true;c.hasHumanInput=human;post(c);return;}}else if(sentExit){return;}sentExit=true;if(visStart){dwell+=Math.max(0,Date.now()-visStart);visStart=0;}updateScroll();var dMs=Math.min(600000,Math.round(dwell));var p=base("engagement","eng");p.dwellMs=dMs;p.interacted=interacted||evts>0||lpClicked||zoomed;p.hasHumanInput=human;p.callIntent=sentTel;p.microEngaged=human&&dMs>=15000&&maxPct>=40;p.scrolledOffer1=sc1||lpClicked;p.lpClicked=Boolean(lpClicked);p.maxScrollPct=maxPct;p.eventCount=evts+(lpClicked?1:0);p.zoomed=zoomed;p.zoomCount=zoomCnt;post(p);}document.addEventListener("click",function(e){var t=e.target&&e.target.closest?e.target.closest('a[href^="tel:"]'):null;if(t){if(e.isTrusted!==false&&!sentTel){sentTel=true;if(e.isTrusted===true){human=true;}var tc=base("call_intent","tel");tc.interacted=true;tc.hasHumanInput=human;tc.callIntent=true;post(tc);}return;}var a=e.target&&e.target.closest?e.target.closest(linkSel):null;if(a){if(e.isTrusted===true){human=true;}flush(true);}},true);document.addEventListener("visibilitychange",function(){if(document.visibilityState==="hidden"){if(visStart){dwell+=Math.max(0,Date.now()-visStart);visStart=0;}flush(false);}else{visStart=Date.now();}});window.addEventListener("pagehide",function(){flush(false);});}catch(_){}})();</script>`;
}

export async function injectLandingTelemetryHtml(html: string, args: InjectLandingTelemetryArgs): Promise<string> {
  const secret = cleanId(args.secret, 256);
  // 留出 8 字节后缀余量（":eng"/":cta"），保证 eventId 永远不超过 schema 上限 128 字符。
  const clickId = cleanId(args.clickId, 120);
  const campaignId = cleanId(args.campaignId, 64);
  if (!secret || !clickId || !campaignId) return html;
  if (html.includes('data-tc-telemetry="1"')) return html;

  const siteId = resolveTelemetrySiteId(args.siteIdFields);
  const sourceId = cleanId(args.sourceId, 64);
  const exp = (args.nowMs ?? Date.now()) + (args.ttlMs ?? DEFAULT_TTL_MS);
  const sig = await signTelemetryClickId(secret, clickId, campaignId, siteId, exp);
  const script = buildLandingTelemetryScript({
    endpoint: args.endpoint || "/t/e",
    clickId,
    campaignId,
    siteId,
    sourceId,
    sig,
    exp,
  });

  // 严禁使用 html.replace(/<\/body>/i, `${script}...`)：替换字符串会解释 siteId 中的 $` / $& / $' 导致 XSS 或 HMAC 破坏。
  const bodyMatches = [...html.matchAll(/<\/body>/gi)];
  const lastBody = bodyMatches.at(-1);
  if (lastBody && lastBody.index !== undefined) {
    return `${html.slice(0, lastBody.index)}${script}\n${html.slice(lastBody.index)}`;
  }
  return `${html}\n${script}`;
}

/** 对 Response 进行安全无损注入（仅处理 text/html，缺少密钥或字段时原样透传）。 */
export async function injectLandingTelemetryResponse(
  response: Response,
  args: InjectLandingTelemetryArgs,
): Promise<Response> {
  const secret = cleanId(args.secret, 256);
  const clickId = cleanId(args.clickId, 120);
  const campaignId = cleanId(args.campaignId, 64);
  if (!secret || !clickId || !campaignId) return response;

  const contentType = response.headers.get("content-type") || "";
  if (!contentType.toLowerCase().includes("text/html")) return response;

  const html = await response.text();
  const injected = await injectLandingTelemetryHtml(html, args);
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  return new Response(injected, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
