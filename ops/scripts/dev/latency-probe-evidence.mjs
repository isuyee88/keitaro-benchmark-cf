export const STRICT_P95_MS = 300;

export function strictProbePasses(requested, successful, p95) {
  return requested > 0 && successful === requested && Number.isFinite(p95) && p95 >= 0 && p95 < STRICT_P95_MS;
}
