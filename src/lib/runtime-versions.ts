import { z } from "zod";
import { executeBatch, prepareStmt, queryOne } from "../infra/db";

const encoder = new TextEncoder();
const id = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/);
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const weight = z.number().int().min(0).max(10000);
const position = z.number().int().min(0).max(10000);
const landingEntry = z.strictObject({ landingId: id, landingVersionId: hash, weight, position });
const offerEntry = z.strictObject({ offerId: id, weight, position });
const flowSchema = z.strictObject({
  v: z.literal(1),
  campaignId: id,
  flowId: id,
  schemaRevision: id,
  offerSelection: z.enum(["before_click", "after_click"]),
  landingPool: z
    .array(landingEntry)
    .max(50)
    .refine((pool) => new Set(pool.map((entry) => entry.landingId)).size === pool.length),
  offerPool: z
    .array(offerEntry)
    .max(50)
    .refine((pool) => new Set(pool.map((entry) => entry.offerId)).size === pool.length),
});
const ctaSchema = z.strictObject({ kind: z.literal("anchor_href"), placeholder: z.literal("{offer}") });
const landingSchema = z.strictObject({
  v: z.literal(1),
  landingId: id,
  contentHash: hash,
  html: z.string().max(1_048_576),
  cta: ctaSchema,
});
export type FlowRuntimeVersionInput = z.infer<typeof flowSchema>;
export type FlowRuntimeVersion = FlowRuntimeVersionInput & { flowVersionId: string };
export type LandingRuntimeVersion = z.infer<typeof landingSchema>;

function invalid(): never {
  throw new Error("Invalid runtime version");
}

async function digest(value: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(value)));
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const object = value as Record<string, unknown>;
    return `{${Object.keys(object)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(object[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

/** Only strict runtime fields participate; input property order is irrelevant. */
function parseFlow(input: unknown): FlowRuntimeVersionInput {
  const parsed = flowSchema.safeParse(input);
  return parsed.success ? parsed.data : invalid();
}

// Identify only an explicit anchor href placeholder. This lexer never rewrites
// the document. Delivery must use HTMLRewriter's actual `a[href]` element handler.
// Raw text, comments and duplicate href attributes cannot activate a capability.

const RAW_TEXT_TAGS = new Set([
  "script",
  "style",
  "textarea",
  "title",
  "xmp",
  "iframe",
  "noembed",
  "noframes",
  "noscript",
  "plaintext",
]);
const VOID_ELEMENTS = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);
const INERT_CONTEXTS = new Set(["select", "option", "template", "frameset"]);

function skipHtmlComment(html: string, start: number): number | null {
  const end = html.indexOf("-->", start + 4);
  return end < 0 ? null : end + 3;
}

function skipDeclaration(html: string, start: number): number | null {
  let cursor = start + 2;
  let quote = "";
  while (cursor < html.length) {
    const char = html[cursor];
    if (quote) {
      if (char === quote) quote = "";
    } else if (char === "'" || char === '"') {
      quote = char;
    } else if (char === ">") {
      cursor++;
      break;
    }
    cursor++;
  }
  return cursor > html.length || html[cursor - 1] !== ">" ? null : cursor;
}

function readTagName(html: string, start: number): { name: string; cursor: number } | null {
  let cursor = start;
  if (!/[A-Za-z]/.test(html[cursor] ?? "")) return null;
  while (/[A-Za-z0-9:-]/.test(html[cursor] ?? "")) cursor++;
  return { name: html.slice(start, cursor).toLowerCase(), cursor };
}

function parseAttributeValue(html: string, cursor: number): { value: string; cursor: number } | null {
  let at = cursor;
  while (/[\t\n\f\r ]/.test(html[at] ?? "")) at++;
  const quote = html[at];
  if (quote === "'" || quote === '"') {
    const end = html.indexOf(quote, at + 1);
    if (end < 0) return null;
    return { value: html.slice(at + 1, end), cursor: end + 1 };
  }
  const valueStart = at;
  while (at < html.length && !/[\t\n\f\r >]/.test(html[at])) at++;
  return { value: html.slice(valueStart, at), cursor: at };
}

function parseAttributes(
  html: string,
  cursor: number,
): { attributes: { name: string; value: string }[]; cursor: number } | null {
  const attributes: { name: string; value: string }[] = [];
  while (cursor < html.length) {
    while (/[\t\n\f\r /]/.test(html[cursor] ?? "")) cursor++;
    if (html[cursor] === ">") {
      cursor++;
      return { attributes, cursor };
    }
    const attributeStart = cursor;
    while (cursor < html.length && !/[\t\n\f\r />=]/.test(html[cursor])) cursor++;
    if (cursor === attributeStart) {
      cursor++;
      continue;
    }
    const attributeName = html.slice(attributeStart, cursor).toLowerCase();
    while (/[\t\n\f\r ]/.test(html[cursor] ?? "")) cursor++;
    let value = "";
    if (html[cursor] === "=") {
      const parsedValue = parseAttributeValue(html, cursor + 1);
      if (parsedValue === null) return null;
      value = parsedValue.value;
      cursor = parsedValue.cursor;
    }
    attributes.push({ name: attributeName, value });
  }
  return null;
}

function skipRawText(html: string, from: number, name: string): number | null {
  const close = new RegExp(`</${name}(?=[\\t\\n\\f\\r />])`, "ig");
  close.lastIndex = from;
  const match = close.exec(html);
  if (!match) return null;
  const end = html.indexOf(">", match.index);
  if (end < 0) return null;
  return end + 1;
}

function skipClosingTag(html: string, start: number, stack: string[]): number | null {
  let cursor = start + 2;
  while (/[A-Za-z0-9:-]/.test(html[cursor] ?? "")) cursor++;
  const closingName = html.slice(start + 2, cursor).toLowerCase();
  const end = html.indexOf(">", cursor);
  if (!closingName || end < 0) return null;
  const stackIndex = stack.lastIndexOf(closingName);
  if (stackIndex >= 0) stack.splice(stackIndex);
  return end + 1;
}

function isOfferAnchor(
  attributes: readonly { name: string; value: string }[],
  stack: readonly string[],
  inertContexts: ReadonlySet<string>,
): boolean {
  if (inertContexts.has(stack[stack.length - 1] ?? "")) return false;
  const hrefs = attributes.filter((attribute) => attribute.name === "href");
  return hrefs.length === 1 && hrefs[0].value === "{offer}";
}

function advancePastRawTextSection(html: string, offset: number, name: string): number | null {
  if (name === "plaintext") return null;
  return skipRawText(html, offset, name);
}

function anchorActivatesCta(
  name: string,
  attributes: readonly { name: string; value: string }[],
  stack: readonly string[],
): boolean {
  return name === "a" && isOfferAnchor(attributes, stack, INERT_CONTEXTS);
}

function skipMarkupPreamble(html: string, start: number): number | null {
  if (html.startsWith("<!--", start)) return skipHtmlComment(html, start);
  return skipDeclaration(html, start);
}

function hasCta(html: string): boolean {
  const stack: string[] = [];
  let offset = 0;
  while (offset < html.length) {
    const start = html.indexOf("<", offset);
    if (start < 0) return false;
    if (html.startsWith("<!--", start) || html[start + 1] === "!" || html[start + 1] === "?") {
      const next = skipMarkupPreamble(html, start);
      if (next === null) return false;
      offset = next;
      continue;
    }
    if (html[start + 1] === "/") {
      const next = skipClosingTag(html, start, stack);
      if (next === null) return false;
      offset = next;
      continue;
    }
    const parsed = readTagName(html, start + 1);
    if (!parsed) {
      offset = start + 1;
      continue;
    }
    const name = parsed.name;
    const attrs = parseAttributes(html, parsed.cursor);
    if (!attrs) return false;
    if (anchorActivatesCta(name, attrs.attributes, stack)) return true;
    offset = attrs.cursor;
    if (RAW_TEXT_TAGS.has(name)) {
      const next = advancePastRawTextSection(html, offset, name);
      if (next === null) return false;
      offset = next;
      continue;
    }
    if (!VOID_ELEMENTS.has(name)) stack.push(name);
  }
  return false;
}

/** Shared by activation validation and immutable publication; delivery still uses HTMLRewriter. */
export function hasControlledLandingCta(html: string): boolean {
  return encoder.encode(html).length <= 1_048_576 && hasCta(html);
}

interface LandingRow {
  landing_id: string;
  content_hash: string;
  html: string;
  cta_json: string;
}
interface FlowRow {
  flow_id: string;
  flow_version_id: string;
  schema_revision: string;
  payload_json: string;
}

function parseLanding(row: LandingRow): LandingRuntimeVersion {
  try {
    const parsed = landingSchema.safeParse({
      v: 1,
      landingId: row.landing_id,
      contentHash: row.content_hash,
      html: row.html,
      cta: JSON.parse(row.cta_json),
    });
    return parsed.success ? parsed.data : invalid();
  } catch {
    return invalid();
  }
}

function parseFlowRow(row: FlowRow): FlowRuntimeVersion {
  try {
    const payload = parseFlow(JSON.parse(row.payload_json));
    if (payload.flowId !== row.flow_id || payload.schemaRevision !== row.schema_revision) invalid();
    if (!hash.safeParse(row.flow_version_id).success) invalid();
    return { ...payload, flowVersionId: row.flow_version_id };
  } catch {
    return invalid();
  }
}

/** Returns null for historical/paired HTML that has no explicit controlled CTA. */
export async function saveLandingRuntimeVersion(
  db: D1Database,
  input: { landingId: string; html: string },
): Promise<LandingRuntimeVersion | null> {
  if (
    !id.safeParse(input.landingId).success ||
    typeof input.html !== "string" ||
    encoder.encode(input.html).length > 1_048_576
  )
    invalid();
  if (!hasCta(input.html)) return null;
  const contentHash = await digest(input.html);
  const cta = { kind: "anchor_href" as const, placeholder: "{offer}" as const };
  const ctaJson = JSON.stringify(cta);
  const results = await executeBatch<LandingRow>(db, [
    prepareStmt(
      db,
      "INSERT INTO runtime_landing_versions(landing_id,content_hash,html,cta_json) VALUES (?,?,?,?) ON CONFLICT(landing_id,content_hash) DO NOTHING",
      [input.landingId, contentHash, input.html, ctaJson],
    ),
    prepareStmt(
      db,
      "SELECT landing_id,content_hash,html,cta_json FROM runtime_landing_versions WHERE landing_id=? AND content_hash=?",
      [input.landingId, contentHash],
    ),
  ]);
  const row = results[1].results?.[0];
  if (!row || row.html !== input.html || row.cta_json !== ctaJson) throw new Error("Runtime version conflict");
  return parseLanding(row);
}

export async function loadLandingRuntimeVersion(
  db: D1Database,
  landingId: string,
  contentHash: string,
): Promise<LandingRuntimeVersion | null> {
  if (!id.safeParse(landingId).success || !hash.safeParse(contentHash).success) invalid();
  const row = await queryOne<LandingRow>(
    db,
    "SELECT landing_id,content_hash,html,cta_json FROM runtime_landing_versions WHERE landing_id=? AND content_hash=?",
    [landingId, contentHash],
  );
  if (!row) return null;
  const result = parseLanding(row);
  if ((await digest(result.html)) !== contentHash || !hasCta(result.html)) invalid();
  return result;
}

export async function saveFlowRuntimeVersion(
  db: D1Database,
  input: FlowRuntimeVersionInput,
): Promise<FlowRuntimeVersion> {
  const payload = parseFlow(input);
  const json = canonical(payload);
  const flowVersionId = await digest(json);
  const results = await executeBatch<FlowRow>(db, [
    prepareStmt(
      db,
      "INSERT INTO runtime_flow_versions(flow_id,flow_version_id,schema_revision,payload_json) VALUES (?,?,?,?) ON CONFLICT(flow_id,flow_version_id) DO NOTHING",
      [payload.flowId, flowVersionId, payload.schemaRevision, json],
    ),
    prepareStmt(
      db,
      "SELECT flow_id,flow_version_id,schema_revision,payload_json FROM runtime_flow_versions WHERE flow_id=? AND flow_version_id=?",
      [payload.flowId, flowVersionId],
    ),
  ]);
  const row = results[1].results?.[0];
  if (!row || row.flow_version_id !== flowVersionId || row.payload_json !== json)
    throw new Error("Runtime version conflict");
  return parseFlowRow(row);
}

export async function loadFlowRuntimeVersion(
  db: D1Database,
  flowId: string,
  flowVersionId: string,
): Promise<FlowRuntimeVersion | null> {
  if (!id.safeParse(flowId).success || !hash.safeParse(flowVersionId).success) invalid();
  const row = await queryOne<FlowRow>(
    db,
    "SELECT flow_id,flow_version_id,schema_revision,payload_json FROM runtime_flow_versions WHERE flow_id=? AND flow_version_id=?",
    [flowId, flowVersionId],
  );
  if (!row) return null;
  const result = parseFlowRow(row);
  const { flowVersionId: _, ...payload } = result;
  if ((await digest(canonical(payload))) !== flowVersionId) invalid();
  return result;
}
