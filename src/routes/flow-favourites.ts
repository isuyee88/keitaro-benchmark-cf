import { Hono } from "hono";
import { z } from "zod";
import type { Env } from "../types";
import { setFlowFavourite } from "../lib/flow-favourites";

const payload = z.object({ is_favourite: z.boolean() }).strict();

/** Mounted beneath the existing admin guard; deliberately does not publish traffic KV. */
export const flowFavourites = new Hono<{ Bindings: Env }>();
flowFavourites.put("/:id/favourite", async (c) => {
  const id = c.req.param("id");
  if (!/^[1-9]\d{0,18}$/.test(id)) return c.json({ ok: false, status: 400, error: "invalid Flow id" }, 400);
  const parsed = payload.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ ok: false, status: 400, error: "is_favourite must be a boolean" }, 400);
  try {
    const row = await setFlowFavourite(c.env.DB, id, parsed.data.is_favourite);
    if (!row) return c.json({ ok: false, status: 404, error: "Flow not found" }, 404);
    return c.json({ ok: true, row });
  } catch {
    return c.json({ ok: false, status: 500, error: "Unable to save Flow favourite" }, 500);
  }
});
