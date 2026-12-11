import { describe, expect, it } from "vitest";
import { app } from "../app";
import { OBJECT_BY_SEGMENT, adminSegment, requireAdmin } from "./auth";
import { signJwt } from "./jwt";
import { createTestD1 } from "./testing/sqlite-d1";

const SECRET = "auth-permissions-coverage-secret-0123456789";

describe("#1192 P1-ae requireAdmin route segment coverage", () => {
  it("every route protected by requireAdmin resolves to a defined permission object or explicit admin-only segment", () => {
    const adminPaths = new Set<string>();
    const routes = app.routes as Array<{ path: string; handler: unknown }>;
    const hasRequireAdmin = new Set<string>();

    for (const r of routes) {
      if (r.handler === requireAdmin) {
        hasRequireAdmin.add(r.path);
      }
      if (r.path.startsWith("/api/admin/")) {
        adminPaths.add(r.path);
      }
    }

    // Collect all concrete mounted prefixes guarded by requireAdmin
    const guardedPaths = new Set<string>([...adminPaths]);
    for (const p of hasRequireAdmin) {
      if (p.endsWith("/*")) {
        const prefix = p.slice(0, -2);
        for (const r of routes) {
          if (r.path === prefix || r.path.startsWith(`${prefix}/`)) {
            guardedPaths.add(r.path);
          }
        }
      } else {
        guardedPaths.add(p);
      }
    }

    // Explicit admin-only / auth segments that bypass OBJECT_BY_SEGMENT intentionally
    const exemptSegments = new Set(["auth", "users", "privacy", "api-keys", "slo", "flow-capabilities", "rum"]);

    const missing: Array<{ path: string; segment: string }> = [];
    for (const path of guardedPaths) {
      if (path === "/api/admin/*" || path === "/api/admin/auth/login") continue;
      // Skip wildcard middleware paths themselves
      if (path.endsWith("/*")) continue;
      const segment = adminSegment(path);
      if (exemptSegments.has(segment)) continue;
      if (!OBJECT_BY_SEGMENT[segment]) {
        missing.push({ path, segment });
      }
    }

    expect(missing).toEqual([]);
  });

  it("member with reports:read can pass requireAdmin on /api/stats/summary, /api/attribution, /api/runtime/custom-metrics, /api/admin/bootstrap, /api/admin/notifications", async () => {
    const DB = await createTestD1();
    try {
      const { token } = await signJwt("member-reports", SECRET, Date.now(), {
        role: "member",
        permissions: { reports: ["read"] },
      });
      const call = (path: string) =>
        app.request(path, { method: "GET", headers: { authorization: `Bearer ${token}` } }, {
          DB,
          ADMIN_JWT_SECRET: SECRET,
        } as never);

      for (const path of [
        "/api/stats/summary",
        "/api/attribution",
        "/api/runtime/custom-metrics",
        "/api/runtime/geo-profiles",
        "/api/admin/bootstrap",
        "/api/admin/notifications",
        "/api/admin/proposals",
      ]) {
        const res = await call(path);
        expect(res.status, `expected ${path} not to return 403`).not.toBe(403);
      }
    } finally {
      await DB.close();
    }
  });
});
