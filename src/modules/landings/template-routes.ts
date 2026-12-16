import { Hono } from "hono";
import {
  landingTemplatePayloadSchema,
  MODULAR_LANDING_MAX_BYTES,
  parseModularContent,
} from "../../../shared/landing-modular";
import { BUILTIN_LANDING_PRESETS, THEME_CATALOG } from "../../../shared/landing-presets";
import type { Env } from "../../types";
import { executeSql, queryAll, queryOne } from "../../infra/db";

interface LandingTemplateRow {
  id: string;
  name: string;
  channel: string;
  description: string;
  theme: string;
  template_url: string | null;
  modular_content_json: string;
  created_at: string;
  updated_at: string;
}

function normalizeModularJson(raw: unknown): string | null {
  const str = typeof raw === "string" ? raw : JSON.stringify(raw);
  if (new TextEncoder().encode(str).length > MODULAR_LANDING_MAX_BYTES) return null;
  const parsed = parseModularContent(str);
  return parsed ? JSON.stringify(parsed) : null;
}

export function createLandingTemplatesRouter(): Hono<{ Bindings: Env }> {
  const r = new Hono<{ Bindings: Env }>();

  r.get("/", async (c) => {
    const custom = c.env.DB
      ? await queryAll<LandingTemplateRow>(
          c.env.DB,
          `SELECT id, name, channel, description, theme, template_url, modular_content_json, created_at, updated_at
           FROM landing_templates WHERE archived_at IS NULL ORDER BY updated_at DESC LIMIT 100`,
        )
      : [];
    return c.json({
      ok: true,
      themes: THEME_CATALOG,
      presets: BUILTIN_LANDING_PRESETS,
      templates: custom,
    });
  });

  r.post("/", async (c) => {
    if (!c.env.DB) return c.json({ ok: false, error: "DB unavailable" }, 503);
    const body = await c.req.json().catch(() => null);
    const parsed = landingTemplatePayloadSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ ok: false, error: parsed.error.issues[0]?.message ?? "Invalid template payload" }, 400);
    }
    const modularJson = normalizeModularJson(parsed.data.modular_content_json);
    if (!modularJson) {
      return c.json({ ok: false, error: "Invalid or oversized modular_content_json" }, 400);
    }
    const id = `tpl_${crypto.randomUUID().slice(0, 12)}`;
    const now = new Date().toISOString();
    await executeSql(
      c.env.DB,
      `INSERT INTO landing_templates (id, name, channel, description, theme, template_url, modular_content_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        parsed.data.name,
        parsed.data.channel,
        parsed.data.description ?? "",
        parsed.data.theme,
        parsed.data.template_url ?? null,
        modularJson,
        now,
        now,
      ],
    );
    const created = await queryOne<LandingTemplateRow>(
      c.env.DB,
      `SELECT id, name, channel, description, theme, template_url, modular_content_json, created_at, updated_at
       FROM landing_templates WHERE id = ?`,
      [id],
    );
    return c.json({ ok: true, template: created }, 201);
  });

  r.put("/:templateId", async (c) => {
    if (!c.env.DB) return c.json({ ok: false, error: "DB unavailable" }, 503);
    const templateId = c.req.param("templateId");
    const body = await c.req.json().catch(() => null);
    const parsed = landingTemplatePayloadSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ ok: false, error: parsed.error.issues[0]?.message ?? "Invalid template payload" }, 400);
    }
    const modularJson = normalizeModularJson(parsed.data.modular_content_json);
    if (!modularJson) {
      return c.json({ ok: false, error: "Invalid or oversized modular_content_json" }, 400);
    }
    const now = new Date().toISOString();
    const res = await executeSql(
      c.env.DB,
      `UPDATE landing_templates
       SET name = ?, channel = ?, description = ?, theme = ?, template_url = ?, modular_content_json = ?, updated_at = ?
       WHERE id = ? AND archived_at IS NULL`,
      [
        parsed.data.name,
        parsed.data.channel,
        parsed.data.description ?? "",
        parsed.data.theme,
        parsed.data.template_url ?? null,
        modularJson,
        now,
        templateId,
      ],
    );
    if (res.changes === 0) return c.json({ ok: false, error: "Template not found" }, 404);
    const updated = await queryOne<LandingTemplateRow>(
      c.env.DB,
      `SELECT id, name, channel, description, theme, template_url, modular_content_json, created_at, updated_at
       FROM landing_templates WHERE id = ?`,
      [templateId],
    );
    return c.json({ ok: true, template: updated });
  });

  r.delete("/:templateId", async (c) => {
    if (!c.env.DB) return c.json({ ok: false, error: "DB unavailable" }, 503);
    const templateId = c.req.param("templateId");
    const res = await executeSql(
      c.env.DB,
      `UPDATE landing_templates SET archived_at = datetime('now'), updated_at = datetime('now') WHERE id = ? AND archived_at IS NULL`,
      [templateId],
    );
    if (res.changes === 0) return c.json({ ok: false, error: "Template not found" }, 404);
    return c.json({ ok: true });
  });

  return r;
}
