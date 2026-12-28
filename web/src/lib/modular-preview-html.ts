/**
 * @module web/src/lib/modular-preview-html
 * Pure client-side HTML assembler for real-time WYSIWYG preview of ModularContent
 * using the exact same theme CSS and block renderer as the Cloudflare Worker edge.
 */
import type { ModularContent } from "../../../shared/landing-modular";
import { renderFloatingParts, renderModularBlocksHtml } from "../../../src/lib/landing-blocks-renderer";
import { buildBuiltInThemeSkeleton } from "../../../src/lib/landing-themes-css";

/** Prevents outbound/legal navigation from leaving the sandboxed preview iframe while keeping in-page `#anchor` jumps. */
const PREVIEW_NAV_GUARD_SCRIPT = `<script>
document.addEventListener("click",function(e){
  var a=e.target&&e.target.closest?e.target.closest("a[href]"):null;
  if(!a)return;
  var href=a.getAttribute("href")||"";
  if(href==="#preview-offer"||href.charAt(0)!=="#"){e.preventDefault();}
});
</script>`;

function injectBeforeLastBodyClose(html: string, snippet: string): string {
  const idx = html.lastIndexOf("</body>");
  if (idx < 0) return `${html}${snippet}`;
  return `${html.slice(0, idx)}${snippet}${html.slice(idx)}`;
}

/** Builds a self-contained HTML document for `<iframe srcDoc>` preview without saving to D1. */
export function buildModularPreviewHtml(content: ModularContent, title = "Landing Preview"): string {
  const skeleton = buildBuiltInThemeSkeleton(content.theme, title);
  const subIds = content.tracking?.subIdParams ?? {};
  const blocks = content.blocks ?? [];
  const blocksHtml = renderModularBlocksHtml(blocks, "#preview-offer", subIds);
  const floating = renderFloatingParts(content.floating, "#preview-offer", subIds, blocks);

  const assembled = skeleton
    .replace('<div data-slot="floating.top"></div>', () => floating.topHtml)
    .replace('<main data-slot="blocks"></main>', () => `<main>${blocksHtml}</main>`)
    .replace('<div data-slot="floating.bottom"></div>', () => floating.bottomHtml);

  return injectBeforeLastBodyClose(assembled, PREVIEW_NAV_GUARD_SCRIPT);
}
