/**
 * @module src/lib/landing-quiz-renderer
 * Renders multi-step Quiz funnel HTML and provides the zero-dependency inline runtime script.
 */
import { normalizeQuizProps, type QuizResult, type QuizStep } from "../../shared/quiz-runtime";

function escapeHtmlText(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export type QuizResultHrefResolver = (result: QuizResult, fallbackOfferBinding: unknown) => string;

function renderQuizStepHtml(step: QuizStep, index: number, total: number): string {
  const hiddenAttr = index > 0 ? " hidden" : "";
  const subtitleHtml = step.subtitle ? `<p class="mod-quiz-sub">${escapeHtmlText(step.subtitle)}</p>` : "";
  const optsHtml = step.options
    .map((o) => {
      const val = escapeHtmlText(o.value);
      const rk = escapeHtmlText(o.resultKey);
      const wt = String(o.weight);
      return `<button type="button" class="mod-quiz-btn" data-quiz-val="${val}" data-quiz-result-key="${rk}" data-quiz-weight="${wt}">${escapeHtmlText(o.label)}</button>`;
    })
    .join("");
  const backHtml =
    index > 0
      ? `<div class="mod-quiz-nav"><button type="button" class="mod-quiz-back" data-quiz-back="1">← Back</button><span class="mod-quiz-meta">Step ${index + 1} / ${total}</span></div>`
      : "";
  return `<div class="mod-quiz-step" data-quiz-step="${index}"${hiddenAttr}><p class="mod-quiz-q">${escapeHtmlText(step.question)}</p>${subtitleHtml}<div class="mod-quiz-opts">${optsHtml}</div>${backHtml}</div>`;
}

function renderQuizResultHtml(result: QuizResult, href: string, showRetake: boolean): string {
  const badgeHtml = result.badge ? `<span class="mod-quiz-badge">${escapeHtmlText(result.badge)}</span>` : "";
  const subHtml = result.subtitle ? `<p>${escapeHtmlText(result.subtitle)}</p>` : "";
  const safeHref = escapeHtmlText(href);
  const retakeHtml = showRetake
    ? `<button type="button" class="mod-quiz-retake" data-quiz-retake="1">Retake Quiz</button>`
    : "";
  return `<div class="mod-quiz-result" data-quiz-result="1" data-quiz-result-key="${escapeHtmlText(result.key)}" hidden>${badgeHtml}<h3>${escapeHtmlText(result.title)}</h3>${subHtml}<div class="mod-quiz-actions"><a class="mod-cta" data-lp-cta="quiz" data-quiz-base-href="${safeHref}" href="${safeHref}" rel="noreferrer noopener">${escapeHtmlText(result.ctaText)}</a>${retakeHtml}</div></div>`;
}

/** Renders a multi-step (or legacy single-step) Quiz funnel block. */
export function renderQuizBlock(props: Record<string, unknown>, resolveResultHref: QuizResultHrefResolver): string {
  const cfg = normalizeQuizProps(props);
  const total = cfg.steps.length;
  const headingHtml = cfg.heading ? `<h2>${escapeHtmlText(cfg.heading)}</h2>` : "";
  const progressHtml =
    cfg.showProgress && total > 1
      ? `<div class="mod-quiz-progress" data-quiz-progress="1"><div class="mod-quiz-bar"><div class="mod-quiz-fill" data-quiz-fill="1" style="width:${Math.round(100 / total)}%"></div></div><span class="mod-quiz-meta" data-quiz-step-label="1">Step 1 / ${total}</span></div>`
      : "";
  const stepsHtml = cfg.steps.map((s, idx) => renderQuizStepHtml(s, idx, total)).join("");
  const matchingHtml =
    cfg.matchingDelayMs > 0
      ? `<div class="mod-quiz-matching" data-quiz-matching="1" hidden><p>${escapeHtmlText(cfg.matchingText)}</p></div>`
      : "";
  const resultsHtml = cfg.results
    .map((r) => renderQuizResultHtml(r, resolveResultHref(r, props.offerBinding), total > 1))
    .join("");
  const trackAttr = cfg.trackParam ? ` data-quiz-track-param="${escapeHtmlText(cfg.trackParam)}"` : "";
  const delayAttr = cfg.matchingDelayMs > 0 ? ` data-quiz-delay="${cfg.matchingDelayMs}"` : "";
  return `<section class="mod-block mod-quiz" data-quiz="1"${trackAttr}${delayAttr}>${headingHtml}${progressHtml}${stepsHtml}${matchingHtml}${resultsHtml}</section>`;
}

/**
 * Zero-dependency inline runtime for multi-step quiz progression, Back/Retake,
 * weighted result matching, optional matching delay, and URL-safe trackParam appending.
 */
export const QUIZ_INTERACTIVE_JS = [
  "document.querySelectorAll('[data-quiz]').forEach(function(q){",
  "var steps=Array.prototype.slice.call(q.querySelectorAll('[data-quiz-step]'));",
  "var results=Array.prototype.slice.call(q.querySelectorAll('[data-quiz-result]'));",
  "if(!steps.length||!results.length)return;",
  "var fill=q.querySelector('[data-quiz-fill]');",
  "var label=q.querySelector('[data-quiz-step-label]');",
  "var matching=q.querySelector('[data-quiz-matching]');",
  "var trackParam=q.getAttribute('data-quiz-track-param')||'';",
  "var delay=parseInt(q.getAttribute('data-quiz-delay')||'0',10)||0;",
  "var idx=0,answers=[],timer=null;",
  "function setProgress(n){var pct=Math.min(100,Math.round(((n+1)/steps.length)*100));if(fill)fill.style.width=pct+'%';if(label)label.textContent='Step '+(n+1)+' / '+steps.length;}",
  "function showStep(n){if(timer){clearTimeout(timer);timer=null;}idx=Math.max(0,Math.min(steps.length-1,n));steps.forEach(function(s,i){s.hidden=i!==idx;});results.forEach(function(r){r.hidden=true;});if(matching)matching.hidden=true;setProgress(idx);}",
  "function appendParam(raw,k,v){if(!raw||!k||!v||raw.charAt(0)==='#')return raw;try{var u=new URL(raw,window.location.href);u.searchParams.set(k,v);return /^https?:/i.test(raw)?u.toString():(u.pathname+u.search+u.hash);}catch(_){var parts=raw.split('#');var base=parts[0];var sep=base.indexOf('?')===-1?'?':'&';return base+sep+encodeURIComponent(k)+'='+encodeURIComponent(v)+(parts[1]?('#'+parts[1]):'');}}",
  "function pickWinner(){var scores={};results.forEach(function(r){scores[r.getAttribute('data-quiz-result-key')||'']=0;});answers.forEach(function(a){if(a.rk&&Object.prototype.hasOwnProperty.call(scores,a.rk)){scores[a.rk]+=a.wt;}});var best=results[0],bestScore=scores[best.getAttribute('data-quiz-result-key')||'']||0;results.forEach(function(r){var sc=scores[r.getAttribute('data-quiz-result-key')||'']||0;if(sc>bestScore){best=r;bestScore=sc;}});return best;}",
  "function finish(){steps.forEach(function(s){s.hidden=true;});if(fill)fill.style.width='100%';var reveal=function(){if(matching)matching.hidden=true;var win=pickWinner();results.forEach(function(r){r.hidden=r!==win;});if(trackParam&&win){var a=win.querySelector('a[data-lp-cta=\"quiz\"]');if(a){var base=a.getAttribute('data-quiz-base-href')||a.getAttribute('href')||'';var val=answers.map(function(x){return x.val;}).filter(Boolean).join('|').slice(0,64);if(val){var next=appendParam(base,trackParam,val);a.setAttribute('href',next);if(a.hasAttribute('data-offer-raw'))a.setAttribute('data-offer-raw',next);}}}};if(delay>0&&matching){matching.hidden=false;timer=setTimeout(reveal,delay);}else{reveal();}}",
  "steps.forEach(function(s,si){s.querySelectorAll('.mod-quiz-btn').forEach(function(b){b.addEventListener('click',function(){var rw=parseInt(b.getAttribute('data-quiz-weight'),10);var wt=(isFinite(rw)&&rw>=0)?rw:1;answers[si]={val:b.getAttribute('data-quiz-val')||'',rk:b.getAttribute('data-quiz-result-key')||'',wt:wt};answers.length=si+1;if(si+1<steps.length){showStep(si+1);}else{finish();}});});});",
  "q.querySelectorAll('[data-quiz-back]').forEach(function(b){b.addEventListener('click',function(){if(idx>0){answers.length=Math.max(0,idx-1);showStep(idx-1);}});});",
  "q.querySelectorAll('[data-quiz-retake]').forEach(function(b){b.addEventListener('click',function(){answers=[];showStep(0);});});",
  "});",
].join("");
