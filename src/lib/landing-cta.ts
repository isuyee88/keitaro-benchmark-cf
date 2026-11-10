/** Rewrite only parsed anchor href attributes. The historical HTML remains unchanged in storage. */
export function rewriteLandingCta(html: string, ctaUrl: string): Response {
  return new HTMLRewriter()
    .on("a[href]", {
      element(element) {
        if (element.getAttribute("href") === "{offer}") element.setAttribute("href", ctaUrl);
      },
    })
    .transform(
      new Response(html, {
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "private, no-store",
          "Referrer-Policy": "no-referrer",
          "X-Content-Type-Options": "nosniff",
        },
      }),
    );
}
