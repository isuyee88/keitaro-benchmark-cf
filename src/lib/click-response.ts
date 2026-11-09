export type OfferRedirectType = "301" | "302" | "meta" | "js";

/** Old KV snapshots have no redirectType; keep their HTTP 302 behavior. */
export function normalizeRedirectType(value: unknown): OfferRedirectType {
  return value === "301" || value === "meta" || value === "js" ? value : "302";
}

function htmlAttribute(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function scriptString(value: string): string {
  return JSON.stringify(value)
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e")
    .replaceAll("&", "\\u0026")
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");
}

/** targetUrl has click attribution applied once; validate old/corrupt KV before browser navigation. */
export function createOfferResponse(targetUrl: string, redirectType: unknown): Response {
  let protocol: string;
  try {
    protocol = new URL(targetUrl).protocol;
  } catch {
    return new Response(null, { status: 404, headers: { "Cache-Control": "no-store" } });
  }
  if (protocol !== "https:" && protocol !== "http:") {
    return new Response(null, { status: 404, headers: { "Cache-Control": "no-store" } });
  }
  const type = normalizeRedirectType(redirectType);
  if (type === "301" || type === "302") {
    return new Response(null, {
      status: type === "301" ? 301 : 302,
      headers: { Location: targetUrl, "Cache-Control": "no-store" },
    });
  }

  const attribute = htmlAttribute(targetUrl);
  const navigation =
    type === "meta"
      ? `<meta http-equiv="refresh" content="0;url=${attribute}">`
      : `<script>window.location.replace(${scriptString(targetUrl)});</script>`;
  return new Response(
    `<!doctype html><html><head><meta charset="utf-8"><title>Redirecting</title>${navigation}</head><body><a href="${attribute}">Continue</a></body></html>`,
    {
      status: 200,
      headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
    },
  );
}
