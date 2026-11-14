import {
  JOURNAL_NAME,
  LIMITS,
  TRACKER_ORIGIN,
  InputError,
  boundedBody,
  capability,
  parseOffer,
  parseReceiver,
  parseRoute,
  parseRun,
  reject,
  runHash,
  sha256,
  verifyCredential,
} from "./contract";
export { LandingQaJournal } from "./journal";

const baseHeaders = {
  "cache-control": "no-store",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
};
const json = (body: unknown, status = 200): Response => Response.json(body, { status, headers: baseHeaders });
function html(content: string, script: string): Response {
  const nonce = crypto.randomUUID().replace(/-/g, "");
  return new Response(
    `<!doctype html><html lang="en"><meta charset="utf-8"><title>Landing QA</title><body>${content}<script nonce="${nonce}">${script}</script></body></html>`,
    {
      headers: {
        ...baseHeaders,
        "content-type": "text/html; charset=utf-8",
        "content-security-policy": `default-src 'none'; script-src 'self' 'nonce-${nonce}'; connect-src 'self'; img-src 'self'; base-uri 'none'; object-src 'none'; form-action 'none'; frame-ancestors 'none'`,
      },
    },
  );
}

export default {
  async fetch(request: Request, env: LandingQaEnv): Promise<Response> {
    try {
      if (new TextEncoder().encode(request.url).byteLength > LIMITS.urlBytes) reject(414, "url_too_large");
      const url = new URL(request.url);
      const route = parseRoute(url.pathname);
      if (!route) return json({ error: "not_found" }, 404);
      const expectedMethod = route.kind === "create" ? ["POST"] : route.kind === "receive" ? ["GET", "POST"] : ["GET"];
      if (!expectedMethod.includes(request.method)) return json({ error: "method_not_allowed" }, 405);
      if (route.kind === "health") {
        if (url.search) reject();
        return json({
          ok: true,
          service: "keitaro-landing-qa",
          protocol: 1,
          trackerOrigin: TRACKER_ORIGIN,
          limits: LIMITS,
          version: env.CF_VERSION_METADATA?.id ?? null,
          tag: env.CF_VERSION_METADATA?.tag ?? null,
          execution: env.CF_VERSION_METADATA?.id ? "versioned" : "local",
        });
      }
      if (route.kind === "create" || route.kind === "read") {
        const authorization = request.headers.get("authorization");
        if (
          !authorization?.startsWith("Bearer ") ||
          !(await verifyCredential(authorization.slice(7), env.QA_ADMIN_TOKEN))
        )
          return json({ error: "unauthorized" }, 401);
        if (url.search) reject();
        if (route.kind === "read") {
          const result = await env.QA_JOURNAL.getByName(JOURNAL_NAME).readRun(route.run);
          return result ? json(result) : json({ error: "run_not_found" }, 404);
        }
        if (request.headers.get("content-type")?.split(";")[0] !== "application/json") reject(415, "content_type");
        const input = parseRun(JSON.parse(await boundedBody(request, LIMITS.runBodyBytes)));
        const result = await env.QA_JOURNAL.getByName(JOURNAL_NAME).createRun(input, await runHash(input), Date.now());
        return result.ok ? json(result, result.created ? 201 : 200) : json({ error: result.code }, result.status);
      }
      let facts: Record<string, string | boolean>;
      let token: string | undefined;
      if (route.kind === "lp") {
        token = capability(url.searchParams);
        facts = { capabilityHash: await sha256(token), referrerPresent: !!request.headers.get("referer") };
      } else if (route.kind === "offer") {
        facts = { ...(await parseOffer(url.searchParams)), referrerPresent: !!request.headers.get("referer") };
      } else {
        if (
          request.method === "POST" &&
          (url.search || request.headers.get("content-type")?.split(";")[0] !== "application/x-www-form-urlencoded")
        )
          reject(415, "content_type");
        const params =
          request.method === "GET"
            ? url.searchParams
            : new URLSearchParams(await boundedBody(request, LIMITS.receiverBodyBytes));
        if (!(await verifyCredential(params.get("key"), env.QA_RECEIVER_TOKEN)))
          return json({ error: "unauthorized" }, 401);
        facts = await parseReceiver(params);
      }
      const result = await env.QA_JOURNAL.getByName(JOURNAL_NAME).record(
        route.run,
        route.caseId,
        route.kind,
        facts,
        Date.now(),
        request.method,
      );
      if (!result.ok) return json({ error: result.code }, result.status);
      if (route.kind === "receive")
        return json(
          { ok: result.receiver!.outcome === "success", sequence: result.sequence },
          result.receiver!.outcome === "failure" ? 503 : 200,
        );
      if (route.kind === "lp")
        return html(
          `<h1>External Landing</h1><a id="offer-link" href="${TRACKER_ORIGIN}/cta/${encodeURIComponent(token!)}" rel="noreferrer" referrerpolicy="no-referrer">Continue to Offer</a>`,
          `history.replaceState(null,"",location.pathname);`,
        );
      return html(
        `<h1 id="offer-arrived">Offer arrived</h1>`,
        `const subid=new URL(location.href).searchParams.get("subid");Object.defineProperty(window,"__landingQa",{value:Object.freeze({subid}),writable:false});history.replaceState(null,"",location.pathname);`,
      );
    } catch (error) {
      if (error instanceof InputError) return json({ error: error.code }, error.status);
      if (error instanceof SyntaxError) return json({ error: "invalid_input" }, 400);
      // Never log exception objects: platform errors can contain a request URL or credentials.
      return json({ error: "unavailable" }, 503);
    }
  },
};
