const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const WORKER = "keitaro-benchmark-cf";

export function isSnapshotCommand(args) {
  return (
    Array.isArray(args) &&
    (JSON.stringify(args) === JSON.stringify(["deployments", "status", "--name", WORKER, "--json"]) ||
      (args.length === 6 &&
        args[0] === "versions" &&
        args[1] === "view" &&
        UUID.test(args[2]) &&
        args[3] === "--name" &&
        args[4] === WORKER &&
        args[5] === "--json"))
  );
}

export function transientSnapshotTimeout(error) {
  return (
    error?.code === "ETIMEDOUT" ||
    error?.name === "TimeoutError" ||
    error?.cause?.code === "UND_ERR_CONNECT_TIMEOUT" ||
    error?.cause?.code === "ETIMEDOUT"
  );
}

export function snapshotCommandError(result) {
  const stderr = String(result?.stderr ?? "");
  const stdout = String(result?.stdout ?? "");
  const combined = `${stderr}\n${stdout}`;
  const timeout =
    !/\b(?:401|403|404)\b/.test(stderr) &&
    (result?.error?.code === "ETIMEDOUT" ||
      /(?:UND_ERR_CONNECT_TIMEOUT|\bETIMEDOUT\b|\brequest timed out\b|The request to Cloudflare's API timed out)/i.test(
        stderr,
      ));
  const code = timeout ? "ETIMEDOUT" : "SNAPSHOT_REJECTED";
  // Surface only strictly whitelisted non-sensitive numeric/enum tokens so operators can diagnose
  // Cloudflare CLI failures without ever leaking credentials, tokens, account IDs, or raw output.
  const details = [`code=${code}`];
  if (Number.isInteger(result?.status)) details.push(`exit=${result.status}`);
  if (typeof result?.signal === "string" && /^SIG[A-Z0-9]+$/.test(result.signal))
    details.push(`signal=${result.signal}`);
  if (typeof result?.error?.code === "string" && /^[A-Z0-9_]{2,32}$/.test(result.error.code))
    details.push(`err=${result.error.code}`);
  const cfCodes = [...new Set([...combined.matchAll(/\[code:\s*(\d{4,6})\]/gi)].map((m) => m[1]))].slice(0, 5);
  if (cfCodes.length) details.push(`cfCodes=${cfCodes.join(",")}`);
  const httpCodes = [
    ...new Set([...combined.matchAll(/\bHTTP\s+([45]\d\d)\b|\bstatus[:\s]+([45]\d\d)\b/gi)].map((m) => m[1] || m[2])),
  ].slice(0, 3);
  if (httpCodes.length) details.push(`http=${httpCodes.join(",")}`);
  return Object.assign(new Error(`Cloudflare command failed; raw output withheld (${details.join(" ")})`), {
    code,
  });
}

async function retrySnapshot(
  operation,
  invoke,
  { delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), onAttempt = () => {} } = {},
) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      return await invoke();
    } catch (error) {
      const timeout = transientSnapshotTimeout(error);
      onAttempt({ operation, attempt, code: timeout ? "SNAPSHOT_TIMEOUT" : "SNAPSHOT_REJECTED" });
      if (!timeout || attempt === 3)
        // eslint-disable-next-line preserve-caught-error -- Provider causes may contain credentials; only fixed categories may escape.
        throw new Error(`${operation}: ${timeout ? "SNAPSHOT_TIMEOUT" : "SNAPSHOT_REJECTED"}`);
      await delay(attempt * 250);
    }
  }
}

/** Argument-level allowlist: mutation commands never reach the retry loop. */
export async function readonlyCommand(args, invoke, options) {
  if (!isSnapshotCommand(args)) throw new Error("snapshot_command_not_allowed");
  return retrySnapshot(args[0] + "-" + args[1], () => invoke(args), options);
}

export async function readonlyService(accountId, invoke, options) {
  if (!/^[a-f0-9]{32}$/i.test(accountId ?? "")) throw new Error("snapshot_account_invalid");
  return retrySnapshot(
    "service-lifecycle",
    () => invoke(`https://api.cloudflare.com/client/v4/accounts/${accountId}/workers/services/${WORKER}`),
    options,
  );
}
