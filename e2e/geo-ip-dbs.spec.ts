import { expect, test, type Page } from "@playwright/test";

import { mockSettingsApi, type SettingsMockState } from "./helpers";

// Task 7：Geo & IP DBs 页面。目录/状态来自 GET /api/admin/ip-dbs，更新走 POST /api/admin/ip-dbs/update，
// 设置（自动更新时间/每源 cadence）复用 settings bundle 的 ip_dbs PUT。

interface Harness {
  state: SettingsMockState;
  updateBodies: Array<Record<string, unknown>>;
  release: () => void;
}

function neverState(sourceId: string) {
  return {
    sourceId,
    status: "never",
    lastAttemptAt: null,
    lastSuccessAt: null,
    etag: null,
    lastModified: null,
    bytes: null,
    records: null,
    sha256: null,
    httpStatus: null,
    error: null,
  };
}

function okState(sourceId: string, bytes: number, records: number, lastSuccessAt: string) {
  return {
    sourceId,
    status: "ok",
    lastAttemptAt: lastSuccessAt,
    lastSuccessAt,
    etag: null,
    lastModified: null,
    bytes,
    records,
    sha256: null,
    httpStatus: 200,
    error: null,
  };
}

// 夹具时间戳相对 now 计算，避免硬编码日期随时间推移把「OK」翻成「Stale」（daily 阈值 2 天）。
const DAY_MS = 86_400_000;
function daysAgoIso(days: number): string {
  return new Date(Date.now() - days * DAY_MS).toISOString();
}

async function openGeoIp(page: Page): Promise<Harness> {
  await page.route("**/api/admin/auth/me**", (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, sub: "admin", role: "administrator", iat: 1, exp: 9999999999 }),
    }),
  );
  const state = await mockSettingsApi(page);

  const sources = [
    {
      id: "iplogs-datacenter-asns",
      name: "IPLogs datacenter ASNs",
      kind: "asn",
      attribution: "iplogs.com",
      enabled: true,
      cadence: "daily",
      state: okState("iplogs-datacenter-asns", 12345, 456, daysAgoIso(1)),
    },
    {
      id: "iplogs-tor-exits",
      name: "IPLogs Tor exits",
      kind: "ip",
      attribution: "The Tor Project",
      enabled: true,
      cadence: "daily",
      state: neverState("iplogs-tor-exits"),
    },
    {
      id: "iplogs-firehol-abusers",
      name: "FireHOL Level 1",
      kind: "ip",
      attribution: "FireHOL",
      enabled: false,
      cadence: "daily",
      state: neverState("iplogs-firehol-abusers"),
    },
    {
      id: "aws-ip-ranges",
      name: "AWS IP ranges",
      kind: "ip",
      attribution: "Amazon Web Services",
      enabled: true,
      cadence: "daily",
      state: { ...neverState("aws-ip-ranges"), status: "error", error: "boom" },
    },
    {
      // weekly cadence + 15 天前（相对 now）成功 → Stale（2×7=14 天阈值）。
      id: "cloudflare-ips-v4",
      name: "Cloudflare IPv4",
      kind: "ip",
      attribution: "Cloudflare",
      enabled: true,
      cadence: "weekly",
      state: okState("cloudflare-ips-v4", 123, 10, daysAgoIso(15)),
    },
  ];

  await page.route("**/api/admin/ip-dbs", async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        config: { autoUpdate: false, updateHourUtc: 3, updateMinuteUtc: 37, sources: {} },
        sources,
      }),
    });
  });

  const updateBodies: Array<Record<string, unknown>> = [];
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  await page.route("**/api/admin/ip-dbs/update", async (route) => {
    updateBodies.push(JSON.parse(route.request().postData() ?? "{}"));
    await gate;
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, results: [] }),
    });
  });

  await page.goto("/settings/geo-dbs");
  return { state, updateBodies, release };
}

test("databases：目录/状态列渲染，且无 MaxMind 第三方库", async ({ page }) => {
  await openGeoIp(page);
  await expect(page.getByRole("heading", { name: "Geo & IP DBs", exact: true })).toBeVisible();
  await expect(page.getByText("MaxMind-style third-party DBs")).toHaveCount(0);

  const table = page.getByTestId("geo-dbs-table");
  await expect(table).toContainText("Cloudflare request.cf");
  await expect(table).toContainText("Cloudflare Bot Management");
  await expect(table).toContainText("IPLogs datacenter ASNs");
  await expect(table.getByRole("columnheader", { name: "Records", exact: true })).toBeVisible();

  await expect(table.getByTestId("ipdb-row-iplogs-datacenter-asns")).toContainText("OK");
  await expect(table.getByTestId("ipdb-row-iplogs-tor-exits")).toContainText("Never");
  await expect(table.getByTestId("ipdb-row-iplogs-firehol-abusers")).toContainText("Disabled");
  await expect(table.getByTestId("ipdb-row-aws-ip-ranges")).toContainText("Error");
  await expect(table.getByTestId("ipdb-row-cloudflare-ips-v4")).toContainText("Stale");
});

test("Update 行 → POST {ids:[id]}，按钮转 Updating 后恢复", async ({ page }) => {
  const h = await openGeoIp(page);
  const row = page.getByTestId("ipdb-row-iplogs-datacenter-asns");
  await row.getByRole("button", { name: "Update", exact: true }).click();

  await expect(row.getByRole("button", { name: "Updating…", exact: true })).toBeDisabled();
  await expect.poll(() => h.updateBodies.length).toBe(1);
  expect(h.updateBodies).toEqual([{ ids: ["iplogs-datacenter-asns"] }]);

  h.release();
  await expect(row.getByRole("button", { name: "Update", exact: true })).toBeEnabled();
  await expect(row.getByRole("button", { name: "Updating…", exact: true })).toHaveCount(0);
});

test("settings：取消源 + 改 cadence → Save PUT ip_dbs 载荷", async ({ page }) => {
  const h = await openGeoIp(page);
  await page.getByRole("button", { name: "settings", exact: true }).click();

  await expect(page.getByText("iplogs.com (CC BY 4.0)")).toBeVisible();
  await page.getByRole("checkbox", { name: "IPLogs Tor exits" }).uncheck();
  await page.getByLabel("Cadence for IPLogs Tor exits").selectOption("weekly");

  const button = page.getByTestId("settings-save");
  await expect(button).toBeEnabled();
  await button.click();
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();

  const saved = h.state.saves.at(-1);
  expect(saved?.key).toBe("ip_dbs");
  expect(saved?.value as any).toMatchObject({
    sources: { "iplogs-tor-exits": { enabled: false, cadence: "weekly" } },
  });
});
