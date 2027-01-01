/**
 * @module src/lib/smart-tracking-script
 * Generates a configurable, zero-dependency inline tracking script for landing pages.
 * Automatically matches affiliate network Sub ID parameter names and injects Sub ID
 * immediately after the Offer ID parameter on click, plus non-blocking beacon telemetry.
 */
import type { TrackingConfig } from "../../shared/landing-modular";
import { AFFILIATE_SUBID_RULES, OFFER_ID_PARAM_KEYS } from "../../shared/smart-subid";

const SAFE_PARAM_RE = /^[a-zA-Z0-9_.-]{1,32}$/;
const DEFAULT_SELECTOR = "a[data-lp-cta], a[data-tc-direct], a[data-offer-link]";

function sanitizeBeaconUrl(raw: string | undefined): string {
  const trimmed = (raw ?? "/cta/beacon").trim();
  if (!trimmed) return "";
  if (trimmed.startsWith("/")) return trimmed;
  try {
    const u = new URL(trimmed);
    return u.protocol === "https:" ? u.toString() : "";
  } catch {
    return "";
  }
}

function sanitizeSelector(raw: string | undefined): string {
  const cleaned = (raw ?? DEFAULT_SELECTOR).replace(/[<>\\\r\n]/g, "").trim();
  return cleaned || DEFAULT_SELECTOR;
}

function sanitizeCustomParam(raw: string | undefined): string {
  const trimmed = (raw ?? "").trim();
  return SAFE_PARAM_RE.test(trimmed) ? trimmed : "";
}

function safeJsonForInlineScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

function buildCompactRules() {
  return AFFILIATE_SUBID_RULES.map((r) => ({
    i: r.id,
    n: r.name,
    p: r.subIdParam,
    h: r.hostPatterns,
    q: r.queryHints ?? [],
    o: r.offerIdKeys,
  }));
}

export interface SmartTrackingScriptOptions {
  defaultClickId?: string;
  ctaSig?: string;
}

function buildSmartTrackerConfig(tracking: Partial<TrackingConfig> | undefined, options: SmartTrackingScriptOptions) {
  return {
    network: (tracking?.affiliateNetwork ?? "auto").trim() || "auto",
    customParam: sanitizeCustomParam(tracking?.customSubIdParam),
    placement: tracking?.subIdPlacement === "append" ? "append" : "after_offer_id",
    clickIdSource: tracking?.clickIdSource ?? "auto",
    selector: sanitizeSelector(tracking?.offerLinkSelector),
    beaconUrl: sanitizeBeaconUrl(tracking?.beaconEndpoint),
    defaultClickId: (options.defaultClickId ?? "").trim(),
    ctaSig: (options.ctaSig ?? "").trim(),
    offerIdKeys: OFFER_ID_PARAM_KEYS,
    rules: buildCompactRules(),
  };
}

function isSmartTrackingDisabled(tracking: Partial<TrackingConfig> | undefined): boolean {
  return Boolean(tracking && (tracking.trackCtaClicks === false || tracking.autoSubIdEnabled === false));
}

/**
 * Renders the configurable client-side smart Offer-link Sub ID tracking script.
 * Returns empty string when CTA tracking or auto Sub ID injection is disabled.
 */
export function renderSmartTrackingScriptHtml(
  tracking: Partial<TrackingConfig> | undefined,
  options: SmartTrackingScriptOptions = {},
): string {
  if (isSmartTrackingDisabled(tracking)) return "";

  const payload = safeJsonForInlineScript(buildSmartTrackerConfig(tracking, options));

  const scriptBody = [
    "(function(){try{",
    `var C=${payload};`,
    "var SK='__tc_cid';",
    "var T0=Date.now(),HP=false,MS=0,EC=0,MA=[],EXITED=false;",
    "function mp(){HP=true;}",
    "function rec(name){if(!name)return;EC++;if(MA.length<12&&MA.indexOf(name)===-1)MA.push(String(name).slice(0,32));}",
    "function collectEng(){return {dwellMs:Math.max(0,Date.now()-T0),scrollPct:MS,eventCount:EC,microActions:MA.slice(0,12)};}",
    "if(window.addEventListener){window.addEventListener('pointermove',mp,{once:true,passive:true});window.addEventListener('touchstart',mp,{once:true,passive:true});window.addEventListener('keydown',mp,{once:true,passive:true});window.addEventListener('scroll',function(){try{var d=document.documentElement;var h=Math.max(1,(d.scrollHeight||1)-(window.innerHeight||0));var p=Math.min(100,Math.round(((window.scrollY||0)/h)*100));if(p>MS)MS=p;}catch(_){}},{passive:true});}",
    "function collectBot(){try{var dw=Date.now()-T0;var tz='';try{tz=Intl.DateTimeFormat().resolvedOptions().timeZone||'';}catch(_){}var hl=Boolean((window.outerWidth===0&&window.outerHeight===0)||(!navigator.languages||!navigator.languages.length));return {wd:Boolean(navigator.webdriver),hl:hl,tz:tz,vp:(window.innerWidth||0)+'x'+(window.innerHeight||0),dwellMs:dw,scrollPct:MS,hasPointer:HP,fastClick:dw<150};}catch(_){return null;}}",
    "function getEdge(){return (window.__tcEdge&&typeof window.__tcEdge==='object')?window.__tcEdge:null;}",
    "function getCid(){",
    "var edge=getEdge();if(edge&&edge.cid)return String(edge.cid);",
    "if(C.defaultClickId)return C.defaultClickId;",
    "var qs=new URLSearchParams(window.location.search||'');",
    "var fromUrl=C.clickIdSource==='uuid'?'':(qs.get('click_id')||qs.get('subid')||qs.get('cid')||qs.get('gclid')||qs.get('fbclid')||qs.get('ttclid')||'');",
    "if(fromUrl){try{sessionStorage.setItem(SK,fromUrl);}catch(_){}return fromUrl;}",
    "var saved='';try{saved=sessionStorage.getItem(SK)||'';}catch(_){}",
    "if(saved)return saved;",
    "var gen=(crypto&&crypto.randomUUID)?crypto.randomUUID():('cid_'+Math.random().toString(36).slice(2)+Date.now().toString(36));",
    "try{sessionStorage.setItem(SK,gen);}catch(_){}",
    "return gen;}",
    "function sendPayload(obj){if(!C.beaconUrl)return;var body=JSON.stringify(obj);if(navigator.sendBeacon)navigator.sendBeacon(C.beaconUrl,body);else if(window.fetch)fetch(C.beaconUrl,{method:'POST',body:body,keepalive:true});}",
    "function flushExit(){if(EXITED||!C.beaconUrl)return;var edge=getEdge();var sig=C.ctaSig||(edge&&edge.sig)||'';if(!sig)return;EXITED=true;sendPayload({event_type:'lp_engagement',click_id:getCid(),sig:sig,engagement:collectEng(),bot:collectBot(),ts:Date.now()});}",
    "function detectRule(u){",
    "var hint=(C.network||'auto').toLowerCase();",
    "var rules=C.rules;var fb=rules[rules.length-1];",
    "var hinted=hint!=='auto'?rules.find(function(r){return r.i===hint||r.n.toLowerCase()===hint;}):null;",
    "var host=u.hostname.toLowerCase();var fp=host+u.pathname.toLowerCase();",
    "var byHost=rules.find(function(r){return r.h.some(function(p){return host===p||host.endsWith('.'+p)||fp.indexOf(p)!==-1;});});",
    "var keys={};u.searchParams.forEach(function(_,k){keys[k.toLowerCase()]=1;});",
    "var byQ=byHost||rules.find(function(r){return r.q.length&&r.q.every(function(k){return keys[k];});})||rules.find(function(r){return r.q.some(function(k){return k.length>=4&&keys[k];});});",
    "var base=hinted||byQ||fb;",
    "return {id:base.i,name:base.n,param:C.customParam||base.p,oKeys:base.o};}",
    "function rewriteOfferUrl(raw,cid){",
    "if(!raw||raw.charAt(0)==='#'||!/^https?:/i.test(raw))return null;",
    "var u;try{u=new URL(raw);}catch(_){return null;}",
    "var m=detectRule(u);",
    "if(/\\{(?:subid|click_id)\\}/i.test(raw)){return {url:raw.replace(/\\{(?:subid|click_id)\\}/gi,encodeURIComponent(cid)),match:m,after:null};}",
    "var lp=m.param.toLowerCase();var entries=[];",
    "u.searchParams.forEach(function(v,k){if(k.toLowerCase()!==lp)entries.push([k,v]);});",
    "var idx=-1;",
    "if(C.placement!=='append'){",
    "var order=m.oKeys.concat(C.offerIdKeys);",
    "for(var i=0;i<order.length&&idx<0;i++){var t=order[i].toLowerCase();for(var j=0;j<entries.length;j++){if(entries[j][0].toLowerCase()===t){idx=j;break;}}}}",
    "var np=new URLSearchParams();var after=null;",
    "if(idx>=0){for(var k=0;k<entries.length;k++){np.append(entries[k][0],entries[k][1]);if(k===idx){np.append(m.param,cid);after=entries[k][0];}}}",
    "else{for(var x=0;x<entries.length;x++)np.append(entries[x][0],entries[x][1]);np.append(m.param,cid);}",
    "u.search=np.toString();return {url:u.toString(),match:m,after:after};}",
    "function decorate(a,cid,emit){",
    "var raw=a.getAttribute('data-offer-raw')||a.getAttribute('href')||'';",
    "if(!a.getAttribute('data-offer-raw'))a.setAttribute('data-offer-raw',raw);",
    "var res=rewriteOfferUrl(raw,cid);if(!res)return null;",
    "a.setAttribute('href',res.url);",
    "a.setAttribute('data-matched-network',res.match.id);",
    "a.setAttribute('data-subid-param',res.match.param);",
    "if(emit&&C.beaconUrl){rec('cta_click');var edge=getEdge();var sig=C.ctaSig||(edge&&edge.sig)||'';sendPayload({event_type:'outbound_click',click_id:cid,sig:sig,offer_url:res.url,matched_network:res.match.id,subid_param:res.match.param,cta_tag:a.getAttribute('data-lp-cta')||'',engagement:collectEng(),bot:collectBot(),ts:Date.now()});}",
    "return res;}",
    "var cid=getCid();",
    "window.__tcSmartTrack={getClickId:getCid,trackAction:rec,flushExit:flushExit,rewriteOfferUrl:function(u){return rewriteOfferUrl(u,getCid());},config:{network:C.network,customParam:C.customParam,placement:C.placement}};",
    "function handle(e){var t=e.target;if(!t||!t.closest)return;if(t.closest('.mod-quiz-btn'))rec('quiz_step');else if(t.closest('[data-copy-code]'))rec('coupon_copy');else if(t.closest('.mod-faq-item summary,.mod-policy-item summary'))rec('faq_toggle');else if(t.closest('.mod-sticky-toc a'))rec('toc_click');var a=t.closest(C.selector);if(a)decorate(a,getCid(),true);}",
    "document.addEventListener('click',handle,true);",
    "document.addEventListener('auxclick',handle,true);",
    "document.addEventListener('change',function(e){if(e.target&&e.target.closest&&e.target.closest('form'))rec('form_interact');},true);",
    "document.addEventListener('visibilitychange',function(){if(document.visibilityState==='hidden')flushExit();});",
    "if(window.addEventListener){window.addEventListener('pagehide',flushExit);}",
    "if(document.readyState==='loading'){document.addEventListener('DOMContentLoaded',function(){document.querySelectorAll(C.selector).forEach(function(a){decorate(a,cid,false);});});}",
    "else{document.querySelectorAll(C.selector).forEach(function(a){decorate(a,cid,false);});}",
    "}catch(_){}})();",
  ].join("");

  return `<script data-tc-smart-tracker="1">${scriptBody}</script>`;
}
