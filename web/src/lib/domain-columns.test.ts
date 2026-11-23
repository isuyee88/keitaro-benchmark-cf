import { describe, expect, it } from "vitest";

import { defaultVisibleColumns, ENTITY_UI } from "./entity-ui";
import { ENTITY_CONFIGS } from "./entities";

describe("#436 domain metadata columns", () => {
  // #460 取代 #436 的「诊断列默认全开」：默认列收敛到适配 1440 视口的 11 列，
  // CF 健康/SSL/错误等诊断列仍必须存在且可通过列配置展开（保留平台优势）。
  it("keeps diagnostic fields available but converges the default columns", () => {
    const defaults = defaultVisibleColumns("domains");
    expect(defaults).toEqual(expect.arrayContaining(["registrar", "dns_provider"]));
    expect(defaults.length).toBeLessThanOrEqual(11);
    for (const key of [
      "ssl_redirect",
      "is_ssl",
      "cloudflare_proxy",
      "error_status",
      "error_note",
      "error_solution",
      "next_check_at",
      "admin_dashboard",
    ]) {
      expect(defaults).not.toContain(key);
    }
    const keys = ENTITY_UI.domains.columns.map((column) => column.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).toContain("dns_nameservers");
  });

  it("keeps observed metadata out of editable fields", () => {
    const fields = ENTITY_CONFIGS.domains.fields.map((field) => field.key);
    for (const key of [
      "registrar",
      "dns_provider",
      "dns_nameservers",
      "ssl_redirect",
      "is_ssl",
      "cloudflare_proxy",
      "error_status",
      "error_note",
      "error_solution",
      "next_check_at",
    ]) {
      expect(fields).not.toContain(key);
    }
    expect(fields).toContain("admin_dashboard");
  });
});
