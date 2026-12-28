import type { NetworkOfferParameter } from "./network-offer-parameters";

export interface ProbeDomainHints {
  firstHopDomain?: string | null;
  lastHopDomain?: string | null;
  intermediateDomains?: string[];
}

export interface DirectBeaconConfig {
  beaconUrl: string;
  clickId?: string;
  offerId?: string;
  campaignId?: string;
  landingId?: string;
}

export interface LandingRenderHooksOptions {
  probe?: ProbeDomainHints;
  hideReferer?: boolean;
  beacon?: DirectBeaconConfig;
}

const SAFE_HOSTNAME_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;

export function sanitizeDomainHint(domain: string | null | undefined): string | null {
  if (!domain || typeof domain !== "string") return null;
  const trimmed = domain.trim().toLowerCase();
  if (!trimmed || trimmed.length > 253) return null;
  return SAFE_HOSTNAME_RE.test(trimmed) ? trimmed : null;
}

/**
 * 仅注入 `<link rel="preconnect">`（第 1 跳联盟域 + 末跳官网域）与 `<link rel="dns-prefetch">`（中间跳）。
 * 严禁对联盟追踪链接输出 `prefetch` 或 `fetch`。
 */
export function buildPreconnectLinksHtml(probe?: ProbeDomainHints): string {
  if (!probe) return "";
  const preconnect = new Set<string>();
  const first = sanitizeDomainHint(probe.firstHopDomain);
  const last = sanitizeDomainHint(probe.lastHopDomain);
  if (first) preconnect.add(first);
  if (last) preconnect.add(last);

  const dnsPrefetch = new Set<string>();
  for (const mid of probe.intermediateDomains ?? []) {
    const clean = sanitizeDomainHint(mid);
    if (clean && !preconnect.has(clean)) dnsPrefetch.add(clean);
  }

  const tags: string[] = [];
  for (const host of preconnect) {
    tags.push(`<link rel="preconnect" href="https://${host}" crossorigin>`);
  }
  for (const host of dnsPrefetch) {
    tags.push(`<link rel="dns-prefetch" href="//${host}">`);
  }
  return tags.join("\n");
}

/**
 * 将访客 click_id UUID 拼入联盟直跳链接（优先替换 `{click_id}` / `{subid}` 宏，否则按网络参数或默认 `click_id` 追加）。
 */
export function buildDirectOutboundUrl(
  baseOfferUrl: string,
  clickId: string,
  networkOfferParameters?: NetworkOfferParameter[],
  fallbackParam = "click_id",
): string {
  const encoded = encodeURIComponent(clickId);
  let resolved = baseOfferUrl;
  let replacedMacro = false;

  if (/\{click_id\}|\{subid\}/i.test(resolved)) {
    resolved = resolved.replace(/\{click_id\}|\{subid\}/gi, encoded);
    replacedMacro = true;
  }

  if (replacedMacro) return resolved;

  try {
    const url = new URL(resolved);
    const paramEntry = networkOfferParameters?.find((p) => {
      const val = (p.value ?? "").toLowerCase();
      return val === "{click_id}" || val === "{subid}" || val === "{sub_id}";
    });
    const paramName = paramEntry?.name?.trim() || fallbackParam;
    if (!url.searchParams.has(paramName)) {
      url.searchParams.set(paramName, clickId);
    }
    return url.toString();
  } catch {
    return resolved;
  }
}

export function buildDirectClickBeaconScript(config: DirectBeaconConfig, hideReferer = false): string {
  const payload = JSON.stringify({
    beaconUrl: config.beaconUrl,
    clickId: config.clickId || "",
    offerId: config.offerId || "",
    campaignId: config.campaignId || "",
    landingId: config.landingId || "",
    hideReferer,
  });

  // 轻量自包含脚本：优先使用边缘注入的 window.__tcEdge.cid/sig，补全直跳链接参数并以 sendBeacon 异步打点
  return `<script data-tc-direct-hook="1">(function(){try{var C=${payload};var k="__tc_cid";var E=(window.__tcEdge&&typeof window.__tcEdge==="object")?window.__tcEdge:null;var cid=(E&&E.cid)||C.clickId||sessionStorage.getItem(k);if(!cid){cid=(crypto&&crypto.randomUUID)?crypto.randomUUID():("cid_"+Math.random().toString(36).slice(2)+Date.now().toString(36));sessionStorage.setItem(k,cid);}var sig=(E&&E.sig)||"";var T0=Date.now(),HP=false;if(window.addEventListener){var mp=function(){HP=true;};window.addEventListener("pointermove",mp,{once:true,passive:true});window.addEventListener("touchstart",mp,{once:true,passive:true});}document.addEventListener("click",function(e){var a=e.target&&e.target.closest?e.target.closest("a[href]"):null;if(!a)return;var h=a.getAttribute("href")||"";if(!a.hasAttribute("data-tc-direct")&&h.indexOf("{click_id}")===-1&&h.indexOf("{subid}")===-1)return;if(h.indexOf("{click_id}")!==-1||h.indexOf("{subid}")!==-1){a.setAttribute("href",h.replace(/\\{click_id\\}|\\{subid\\}/gi,encodeURIComponent(cid)));}if(C.hideReferer){var r=(a.getAttribute("rel")||"").split(/\\s+/).filter(Boolean);if(r.indexOf("noreferrer")===-1)r.push("noreferrer");if(r.indexOf("noopener")===-1)r.push("noopener");a.setAttribute("rel",r.join(" "));}var dw=Date.now()-T0;var body=JSON.stringify({click_id:cid,sig:sig,offer_id:C.offerId,campaign_id:C.campaignId,landing_id:C.landingId,bot:{wd:Boolean(navigator.webdriver),dwellMs:dw,hasPointer:HP,fastClick:dw<150},ts:Date.now()});if(navigator.sendBeacon){navigator.sendBeacon(C.beaconUrl,body);}else if(window.fetch){fetch(C.beaconUrl,{method:"POST",body:body,keepalive:true});}},true);}catch(_){}})();</script>`;
}

export function injectLandingRenderHooks(html: string, options: LandingRenderHooksOptions): string {
  let out = html;
  const headAdditions: string[] = [];

  if (options.hideReferer) {
    headAdditions.push('<meta name="referrer" content="no-referrer">');
  }
  const preconnectHtml = buildPreconnectLinksHtml(options.probe);
  if (preconnectHtml) {
    headAdditions.push(preconnectHtml);
  }

  if (headAdditions.length > 0) {
    const headBlock = `${headAdditions.join("\n")}\n`;
    if (/<\/head>/i.test(out)) {
      out = out.replace(/<\/head>/i, `${headBlock}</head>`);
    } else {
      out = `${headBlock}${out}`;
    }
  }

  if (options.beacon?.beaconUrl) {
    const script = buildDirectClickBeaconScript(options.beacon, Boolean(options.hideReferer));
    if (/<\/body>/i.test(out)) {
      out = out.replace(/<\/body>/i, `${script}\n</body>`);
    } else {
      out = `${out}\n${script}`;
    }
  }

  return out;
}
