/**
 * @module web/src/lib/json-diff
 * #1956 PR-3: Pure JSON formatting and line-level diff utility for in-app troubleshooting drawers.
 */

export interface DiffLine {
  kind: "same" | "add" | "remove";
  text: string;
}

/** Format arbitrary JSON value or JSON string into pretty-printed text (falls back to raw string). */
export function formatJsonText(value: unknown): string {
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return "";
    try {
      return JSON.stringify(JSON.parse(trimmed), null, 2);
    } catch {
      return value;
    }
  }
  try {
    return JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    return String(value);
  }
}

/** Compute a simple LCS line diff between two formatted JSON/text payloads (bounded for UI safety). */
export function computeLineDiff(before: unknown, after: unknown, maxLines = 400): DiffLine[] {
  const left = formatJsonText(before).split("\n").slice(0, maxLines);
  const right = formatJsonText(after).split("\n").slice(0, maxLines);
  const m = left.length;
  const n = right.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));

  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i][j] = left[i] === right[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }

  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (left[i] === right[j]) {
      out.push({ kind: "same", text: left[i] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      out.push({ kind: "remove", text: left[i] });
      i++;
    } else {
      out.push({ kind: "add", text: right[j] });
      j++;
    }
  }
  while (i < m) out.push({ kind: "remove", text: left[i++] });
  while (j < n) out.push({ kind: "add", text: right[j++] });
  return out;
}
