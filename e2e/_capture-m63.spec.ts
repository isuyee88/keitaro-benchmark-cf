import { test, expect, type Route } from "@playwright/test";

// M6.3 截图脚本（默认跳过）：CAPTURE_PARITY=1 npx playwright test e2e/_capture-m63.spec.ts
// 输出到 tmp/parity-baseline/ours/，用于与 tmp/parity-baseline/shots/ 对照。
declare const process: { env: Record<string, string | undefined> };

const OUT = "tmp/parity-baseline/ours";

const json = (route: Route, body: unknown) =>
  route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });

async function mock(page: import("@playwright/test").Page) {
  const rows: Record<string, Array<Record<string, unknown>>> = {
    campaigns: Array.from({ length: 3 }, (_, i) => ({
      id: `c${i + 1}`,
      name: `Campaign ${i + 1}`,
      state: "active",
      default_offer_id: null,
      notes: null,
    })),
    offers: Array.from({ length: 3 }, (_, i) => ({
      id: `o${i + 1}`,
      name: `Offer ${i + 1}`,
      url: "https://example.com",
      currency: "USD",
      payout: 2,
      status: "active",
      notes: null,
    })),
    sources: [{ id: "s1", name: "Source 1", type: "manual", api_config: null }],
    networks: [{ id: "n1", name: "Network 1", status: "active", notes: null }],
    landings: [{ id: "l1", name: "Landing 1", type: "local", campaign_id: null, html: "" }],
    domains: [{ id: "d1", hostname: "demo.example.com", campaign_id: null, is_primary: 1 }],
    flows: [{ id: "f1", campaign_id: "c1", name: "Flow 1", offer_id: "o1", landing_id: null, is_default: 0 }],
  };

  await page.route("**/api/admin/auth/me**", (r) => json(r, { ok: true, sub: "admin", iat: 1, exp: 9999999999 }));
  await page.route(/\/api\/admin\/(campaigns|offers|flows|landings|sources|networks|domains)\/([^/?]+)$/, (route) => {
    const parts = new URL(route.request().url()).pathname.split("/");
    const name = parts[3];
    const id = parts[4];
    const row = (rows[name] ?? []).find((r) => String(r.id) === id);
    return row ? json(route, { ok: true, row }) : json(route, { ok: false, status: 404, error: "not found" });
  });
  await page.route(/\/api\/admin\/(campaigns|offers|flows|landings|sources|networks|domains)(\?[^/]*)?$/, (route) => {
    const name = new URL(route.request().url()).pathname.split("/")[3];
    return json(route, { ok: true, limit: 200, offset: 0, rows: rows[name] ?? [] });
  });
  await page.route("**/api/report/over**", (route) => {
    const dim = new URL(route.request().url()).searchParams.get("dim") ?? "campaignId";
    return json(route, {
      ok: true,
      dim,
      since: "",
      rows: [
        {
          [dim]: "c1",
          clicks: 1234,
          uniques: 1000,
          cost: 12.5,
          conversions: 5,
          revenue: 50,
          profit: 37.5,
          cr: 0.00405,
          epc: 0.0405,
          roi: 3,
        },
        {
          [dim]: "o1",
          clicks: 1234,
          uniques: 1000,
          cost: 12.5,
          conversions: 5,
          revenue: 50,
          profit: 37.5,
          cr: 0.00405,
          epc: 0.0405,
          roi: 3,
        },
        {
          [dim]: "s1",
          clicks: 1234,
          uniques: 1000,
          cost: 12.5,
          conversions: 5,
          revenue: 50,
          profit: 37.5,
          cr: 0.00405,
          epc: 0.0405,
          roi: 3,
        },
        {
          [dim]: "l1",
          clicks: 1234,
          uniques: 1000,
          cost: 12.5,
          conversions: 5,
          revenue: 50,
          profit: 37.5,
          cr: 0.00405,
          epc: 0.0405,
          roi: 3,
        },
      ],
    });
  });
}

test.skip(!process.env.CAPTURE_PARITY, "capture only");

test("capture m6.3 object line", async ({ page }) => {
  await mock(page);
  await page.setViewportSize({ width: 1280, height: 720 });

  const shots: Array<[string, string]> = [
    ["/campaigns", "campaigns"],
    ["/campaigns/c1", "campaign-editor"],
    ["/offers", "offers"],
    ["/offers/new", "offer-editor"],
    ["/sources", "traffic-sources"],
    ["/sources/new", "source-editor"],
    ["/networks", "affiliate-networks"],
    ["/networks/new", "network-editor"],
    ["/landings", "landings"],
    ["/landings/new", "landing-editor"],
    ["/domains", "domains"],
    ["/domains/new", "domain-editor"],
    ["/flows", "flows"],
    ["/flows/new", "flow-editor"],
  ];

  for (const [path, name] of shots) {
    await page.goto(path);
    await page.waitForTimeout(150);
    await page.screenshot({ path: `${OUT}/${name}.png`, fullPage: false });
  }
  // #1148：最后一张 /flows/new 整页编辑器已挂载（旧 entity-modal 已不再渲染）。
  await expect(page.getByTestId("fullpage-entity-editor")).toBeVisible();
});
