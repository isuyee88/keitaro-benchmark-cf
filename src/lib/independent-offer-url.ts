/** Same anti-loop boundary for management diagnostics and public independent delivery. */
export function safeIndependentOfferUrl(value: string, audience: string): boolean {
  try {
    const target = new URL(value);
    const tracker = new URL(audience);
    const host = (url: URL) => `${url.hostname.toLowerCase().replace(/\.+$/, "")}:${url.port}`;
    return (
      ["https:", "http:"].includes(target.protocol) &&
      tracker.origin === audience &&
      !target.username &&
      !target.password &&
      host(target) !== host(tracker)
    );
  } catch {
    return false;
  }
}
