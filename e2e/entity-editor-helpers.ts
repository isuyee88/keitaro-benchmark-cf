import type { Page, Request, Route } from "@playwright/test";

import { mockOfferCapacityApi, mockSettingsApi } from "./helpers";

// 编辑器模块（#610/#612/#621/#615）专属 e2e 桩基座：固定行的实体 store + 标准信封，
// 不影响既有 spec；新建对象弹窗所需 settings/relations/report 一并覆盖。

export type Row = Record<string, unknown>;

const ENTITY_RE = /\/api\/admin\/(campaigns|offers|flows|landings|sources|networks|domains|groups)(\?[^/]*)?$/;
const ITEM_RE = /\/api\/admin\/(campaigns|offers|flows|landings|sources|networks|domains|groups)\/([^/?]+)(\?.*)?$/;

const json = (route: Route, status: number, body: unknown) =>
  route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });

export interface EditorApiFixture {
  /** POST/PUT 保存（新建/编辑）拦截；undefined 走默认 201/200。返回 falsy 时用默认语义续。 */
  saveHook?: (request: Request, body: unknown, name: string) => Promise<{ status: number; body: unknown } | undefined>;
  store: Record<string, Row[]>;
  saveRequests: Array<{ method: string; name: string; body: unknown }>;
}

/** 覆盖编辑器（含新建弹窗）所需的全部接口；缺桩时明确记录而非静默 401。 */
export async function mockEditorApi(page: Page, seed: Partial<Record<string, Row[]>> = {}): Promise<EditorApiFixture> {
  const fixture: EditorApiFixture = { store: {}, saveRequests: [] };
  for (const name of ["campaigns", "offers", "flows", "landings", "sources", "networks", "domains", "groups"]) {
    fixture.store[name] = (seed[name] ?? []).map((row) => ({ ...row }));
  }

  // 漏桩的 admin 接口直接 500，让错误态可见（不跳登录）。
  await page.route("**/api/admin/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    return json(route, 500, { ok: false, status: 500, error: `unmocked admin API: ${path}` });
  });
  await page.route("**/api/admin/auth/me**", (route) =>
    json(route, 200, { ok: true, sub: "admin", role: "administrator", iat: 1, exp: 9999999999 }),
  );
  await mockSettingsApi(page);
  // Offer 编辑器 Main tab 读取实时容量；放在 500 兜底之后注册，避免误记 unmocked。
  await mockOfferCapacityApi(page);
  await page.route("**/api/report/over**", (route) => json(route, 200, { ok: true, rows: [] }));
  // Campaign 整页编辑器的 Flows 面板会查 /api/report/group（flowStatsQ）；未桩时打到真实
  // Worker 返回 401 → api.ts 清 token 并把整个测试踢回 /login（campaign 编辑器用例假失败）。
  await page.route("**/api/report/group**", (route) => json(route, 200, { ok: true, dims: [], rows: [] }));
  await page.route("**/api/admin/tracking-links", (route) =>
    json(route, 200, {
      ok: true,
      url: "https://t.demo.example/c/1",
      token: null,
      campaignId: "1",
      offerId: "",
      issuedAt: new Date().toISOString(),
    }),
  );
  await page.route("**/api/admin/flows/*/monitoring-tasks**", (route) => json(route, 200, { ok: true, tasks: [] }));

  await page.route(ITEM_RE, async (route) => {
    const parts = new URL(route.request().url()).pathname.split("/");
    const name = parts[3];
    const id = decodeURIComponent(parts[4]);
    const rows = fixture.store[name] ?? [];
    const idx = rows.findIndex((row) => String(row.id) === id);
    if (idx < 0) return json(route, 404, { ok: false, status: 404, error: "not found" });
    const method = route.request().method();
    if (method === "DELETE") {
      rows[idx] = { ...rows[idx], archived_at: new Date().toISOString() };
      return json(route, 200, { ok: true, archived: true });
    }
    if (method === "PUT") {
      const body = (await route.request().postDataJSON()) as Row;
      fixture.saveRequests.push({ method, name, body });
      if (fixture.saveHook) {
        const override = await fixture.saveHook(route.request(), body, name);
        if (override) return json(route, override.status, override.body);
      }
      rows[idx] = { ...rows[idx], ...body };
      return json(route, 200, { ok: true, row: rows[idx] });
    }
    return json(route, 200, { ok: true, row: name === "flows" ? { schema_rows: [], ...rows[idx] } : rows[idx] });
  });

  await page.route(ENTITY_RE, async (route) => {
    const url = new URL(route.request().url());
    const name = url.pathname.split("/")[3];
    const rows = fixture.store[name] ?? [];
    if (route.request().method() === "POST") {
      const body = (await route.request().postDataJSON()) as Row;
      fixture.saveRequests.push({ method: "POST", name, body });
      if (fixture.saveHook) {
        const override = await fixture.saveHook(route.request(), body, name);
        if (override) return json(route, override.status, override.body);
      }
      const row = { id: `${name}-${rows.length + 1}`, created_at: "", updated_at: "", ...body };
      rows.push(row);
      return json(route, 201, { ok: true, row, ...(name === "flows" ? { monitoring_tasks: [] } : {}) });
    }
    const rawLimit = Number(url.searchParams.get("limit") ?? 100);
    if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > 1000) {
      return json(route, 400, { ok: false, status: 400, error: "bad ?limit=" });
    }
    const limit = rawLimit;
    const offset = Math.max(0, Number(url.searchParams.get("offset") ?? 0));
    const text = (url.searchParams.get("q") ?? "").trim().toLowerCase();
    const state = url.searchParams.get("state") ?? "";
    const searchKey = name === "domains" ? "hostname" : "name";
    const filtered = rows
      .filter((row) => !row.archived_at)
      .filter((row) =>
        text
          ? String(row[searchKey] ?? "")
              .toLowerCase()
              .includes(text)
          : true,
      )
      .filter((row) => (state ? String(row.state ?? row.status ?? "") === state : true));
    return json(route, 200, {
      ok: true,
      limit,
      offset,
      total: filtered.length,
      rows: filtered.slice(offset, offset + limit),
    });
  });

  return fixture;
}
