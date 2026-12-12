// Acceptance contract for the client first-hop 302 probe (docs/acceptance-contract.md):
// nearest-rank client P95 strictly below 200ms over at least 200 successful samples.
export const STRICT_P95_MS = 200;
export const MIN_ACCEPTANCE_SAMPLES = 200;

export function strictProbePasses(requested, successful, p95, targetMs = STRICT_P95_MS) {
  return (
    Number.isSafeInteger(requested) &&
    requested >= MIN_ACCEPTANCE_SAMPLES &&
    successful === requested &&
    typeof p95 === "number" &&
    Number.isFinite(p95) &&
    p95 >= 0 &&
    p95 < targetMs
  );
}

// A quoted Server-Timing description can contain commas and semicolons.
const METRIC = /(?:[^",]|"(?:[^"\\]|\\.)*")+/g;

/** cold = config or capacity was served from D1 on this click; hot = a source is known and none is D1. */
export function sampleTemperature(serverTiming) {
  const metrics = typeof serverTiming === "string" ? (serverTiming.match(METRIC) ?? []) : [];
  let known = false;
  for (const metric of metrics) {
    const match = /^\s*(cfg-src|cap-src):(memo|cache|kv|d1|none)\s*(?:;|$)/.exec(metric);
    if (!match) continue;
    if (match[2] === "d1") return "cold";
    known = true;
  }
  return known ? "hot" : "unknown";
}
