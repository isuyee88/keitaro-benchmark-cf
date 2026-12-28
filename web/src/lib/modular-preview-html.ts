/**
 * @module web/src/lib/modular-preview-html
 * Pure client-side HTML assembler for real-time WYSIWYG preview of ModularContent
 * using the exact same theme CSS and block renderer as the Cloudflare Worker edge.
 */
import type { ModularContent } from "../../../shared/landing-modular";
import { renderFloatingParts, renderModularBlocksHtml } from "../../../src/lib/landing-blocks-renderer";
import { buildBuiltInThemeSkeleton } from "../../../src/lib/landing-themes-css";

const PREVIEW_INTERACTIVE_SCRIPT = `<script>
document.addEventListener("click",function(e){
  var btn=e.target&&e.target.closest?e.target.closest("[data-coupon]"):null;
  if(btn){
    var code=btn.getAttribute("data-coupon")||"";
    if(navigator.clipboard&&code)navigator.clipboard.writeText(code).catch(function(){});
    var orig=btn.textContent;
    btn.textContent="Copied: "+code;
    setTimeout(function(){btn.textContent=orig;},1200);
    return;
  }
  var a=e.target&&e.target.closest?e.target.closest("a[href]"):null;
  if(a&&a.getAttribute("href")==="#preview-offer"){e.preventDefault();}
});
</script>`;

/** Builds a self-contained HTML document for `<iframe srcDoc>` preview without saving to D1. */
export function buildModularPreviewHtml(content: ModularContent, title = "Landing Preview"): string {
  const skeleton = buildBuiltInThemeSkeleton(content.theme, title);
  const subIds = content.tracking?.subIdParams ?? {};
  const blocksHtml = renderModularBlocksHtml(content.blocks ?? [], "#preview-offer", subIds);
  const floating = renderFloatingParts(content.floating, "#preview-offer", subIds);

  return skeleton
    .replace('<div data-slot="floating.top"></div>', floating.topHtml)
    .replace('<main data-slot="blocks"></main>', `<main>${blocksHtml}</main>`)
    .replace('<div data-slot="floating.bottom"></div>', floating.bottomHtml)
    .replace("</body>", `${PREVIEW_INTERACTIVE_SCRIPT}</body>`);
}
