/** Illustrative outbound values only; the public Campaign entry never supplies attribution credentials. */
export function trackingOutboundPreview(form: Readonly<Record<string, unknown>>): string {
  const params = new URLSearchParams({ subid: "{clickToken}" });
  if (form.send_se_referrer === 1) params.set("se_referrer", "{referrer}");
  if (form.use_title_as_keyword === 1) params.set("keyword", "{keyword}");
  return params.toString();
}
