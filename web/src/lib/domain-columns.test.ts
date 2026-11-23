import { describe, expect, it } from "vitest";

import { defaultVisibleColumns, ENTITY_UI } from "./entity-ui";
import { ENTITY_CONFIGS } from "./entities";

describe("#436 domain metadata columns", () => {
  it("shows diagnostic fields by default", () => {
    expect(defaultVisibleColumns("domains")).toEqual(
      expect.arrayContaining([
        "registrar",
        "dns_provider",
        "ssl_redirect",
        "is_ssl",
        "cloudflare_proxy",
        "error_status",
        "error_note",
        "error_solution",
        "next_check_at",
        "admin_dashboard",
      ]),
    );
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
