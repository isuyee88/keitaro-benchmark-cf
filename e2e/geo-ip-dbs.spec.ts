import { expect, test, type Page } from "@playwright/test";

import { mockSettingsApi, seedLocale, type SettingsMockState } from "./helpers";

// #1549 follow-up：Geo DBs 页已双语化，本 spec 的断言沿用英文文案，固定 en-US。
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("i18nextLng", "en-US"));
});

// Task 7：Geo & IP DBs 页面。目录/状态来自 GET /api/admin/ip-dbs，更新走 POST /api/admin/ip-dbs/update，
// 设置（自动更新时间/每源 cadence）复用 settings bundle 的 ip_dbs PUT。
// #1547：加载骨架/失败重试、Tab URL+ARIA、prevInitial 同步、最后代理分类锁定、两键保存部分失败保留草稿。

interface Harness {
  state: SettingsMockState;
  updateBodies: Array<Record<string, unknown>>;
  repSaves: Array<Record<string, unknown>>;
  release: () => void;
  releaseIpDbs: () => void;
  failNextReputation: () => void;
}

interface OpenOptions {
  holdIpDbs?: boolean;
  failIpDbsOnce?: boolean;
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

async function openGeoIp(page: Page, options: OpenOptions = {}): Promise<Harness> {
  await seedLocale(page);
  let failIpDbsOnce = options.failIpDbsOnce === true;
  let holdIpDbs = options.holdIpDbs === true;
  let ipDbsGate!: () => void;
  const ipDbsGatePromise = new Promise<void>((resolve) => (ipDbsGate = resolve));
  if (!holdIpDbs) ipDbsGate();

  await page.route("**/api/admin/auth/me**", (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, sub: "admin", role: "administrator", iat: 1, exp: 9999999999 }),
    }),
  );
  const state = await mockSettingsApi(page);
  state.data.settings.ip_reputation = {
    enabled: false,
    proxyClasses: ["tor", "vpn", "hosting"],
    useTrustedLists: true,
    observeOnly: true,
  };

  const repSaves: Array<Record<string, unknown>> = [];
  let repFail = false;
  // 夹具 helpers 的 API_TO_SETTINGS 未登记 ip_reputation（不能改 helpers.ts），在此补齐 PUT 契约。
  await page.route("**/api/admin/settings/ip_reputation", async (route) => {
    if (route.request().method() !== "PUT") return route.fallback();
    const body = JSON.parse(route.request().postData() ?? "{}") as Record<string, unknown>;
    repSaves.push(body);
    if (repFail) {
      repFail = false;
      return route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ ok: false, error: "reputation write failed" }),
      });
    }
    state.data.settings.ip_reputation = body;
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, key: "ip_reputation", value: body }),
    });
  });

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
    if (failIpDbsOnce) {
      failIpDbsOnce = false;
      return route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({ ok: false, error: "ip-dbs unavailable" }),
      });
    }
    if (holdIpDbs) await ipDbsGatePromise;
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
  return {
    state,
    updateBodies,
    repSaves,
    release,
    releaseIpDbs: () => {
      holdIpDbs = false;
      ipDbsGate();
    },
    failNextReputation: () => {
      repFail = true;
    },
  };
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

test("#1547 loading 显示骨架而非合成 Never 行；失败显示错误 + Retry 且不伪造数据", async ({ page }) => {
  const h = await openGeoIp(page, { holdIpDbs: true });
  await expect(page.getByTestId("geo-dbs-loading")).toBeVisible();
  // 加载中不得出现任何合成源行（旧实现会伪造 “Never”）。
  await expect(page.locator('[data-testid^="ipdb-row-"]')).toHaveCount(0);
  h.releaseIpDbs();
  await expect(page.getByTestId("geo-dbs-loading")).toHaveCount(0);
  await expect(page.getByTestId("ipdb-row-iplogs-datacenter-asns")).toContainText("OK");
});

test("#1547 目录加载失败：错误 + Retry 恢复，期间不展示可覆盖空表单/合成行", async ({ page }) => {
  await openGeoIp(page, { failIpDbsOnce: true });
  const alert = page.getByTestId("geo-dbs-error");
  await expect(alert).toBeVisible();
  await expect(alert).toContainText("ip-dbs unavailable");
  await expect(page.locator('[data-testid^="ipdb-row-"]')).toHaveCount(0);
  await expect(page.getByTestId("geo-dbs-table")).not.toContainText("Cloudflare request.cf");
  await alert.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(page.getByTestId("geo-dbs-error")).toHaveCount(0);
  await expect(page.getByTestId("ipdb-row-iplogs-datacenter-asns")).toContainText("OK");
  await expect(page.getByTestId("geo-dbs-table")).toContainText("Cloudflare request.cf");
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

test("settings：取消源 + 改 cadence → Save 依次 PUT ip_dbs 与 ip_reputation", async ({ page }) => {
  const h = await openGeoIp(page);
  await page.getByRole("tab", { name: "Settings", exact: true }).click();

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
  expect(h.repSaves).toHaveLength(1);
});

test("#1547 Tabs：URL 持久化、id/aria-controls/aria-labelledby 与方向键", async ({ page }) => {
  await openGeoIp(page);
  await expect(page.getByRole("tablist", { name: "Geo DB views" })).toBeVisible();
  const databases = page.getByRole("tab", { name: "Databases", exact: true });
  const settings = page.getByRole("tab", { name: "Settings", exact: true });
  await expect(databases).toHaveAttribute("aria-selected", "true");
  await expect(settings).toHaveAttribute("aria-selected", "false");
  const databasesId = await databases.getAttribute("id");
  const databasesControls = await databases.getAttribute("aria-controls");
  expect(databasesId).toBeTruthy();
  expect(databasesControls).toBeTruthy();
  const panel = page.locator(`[id="${databasesControls}"]`);
  await expect(panel).toHaveAttribute("role", "tabpanel");
  await expect(panel).toHaveAttribute("aria-labelledby", databasesId!);

  await settings.click();
  await expect(page).toHaveURL(/[?&]tab=settings/);
  await expect(settings).toHaveAttribute("aria-selected", "true");
  const settingsControls = await settings.getAttribute("aria-controls");
  expect(settingsControls).toBeTruthy();
  await expect(page.locator(`[id="${settingsControls}"]`)).toHaveAttribute(
    "aria-labelledby",
    (await settings.getAttribute("id"))!,
  );

  // 刷新恢复 Settings Tab。
  await page.reload();
  await expect(page.getByRole("tab", { name: "Settings", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByText("Enable IP reputation")).toBeVisible();

  // 后退回到 Databases。
  await page.goBack();
  await expect(page.getByRole("tab", { name: "Databases", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByTestId("geo-dbs-table")).toContainText("Cloudflare request.cf");

  // 方向键切换 Tab 并写入 URL。
  await page.getByRole("tab", { name: "Databases", exact: true }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("tab", { name: "Settings", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(page).toHaveURL(/[?&]tab=settings/);
});

test("#1547 最后一项代理分类被锁定并给出提示（不再静默忽略取消）", async ({ page }) => {
  await openGeoIp(page);
  await page.getByRole("tab", { name: "Settings", exact: true }).click();
  await page.getByRole("checkbox", { name: "VPN", exact: true }).uncheck();
  await page.getByRole("checkbox", { name: "Data center / cloud", exact: true }).uncheck();
  const tor = page.getByRole("checkbox", { name: "Tor exit", exact: true });
  await expect(tor).toBeChecked();
  await expect(tor).toBeDisabled();
  await expect(page.getByTestId("geo-proxy-min-note")).toContainText("At least one class must remain counted as proxy");
  await expect(page.getByText("At least one class must remain counted as proxy")).toBeVisible();
});

test("#1547 两键保存部分失败：明确告知 ip_dbs 已保存、保留 rep 草稿并可重试", async ({ page }) => {
  const h = await openGeoIp(page);
  await page.getByRole("tab", { name: "Settings", exact: true }).click();
  await page.getByRole("checkbox", { name: "IPLogs Tor exits" }).uncheck();
  await page.getByLabel("Cadence for IPLogs Tor exits").selectOption("weekly");
  h.failNextReputation();
  const save = page.getByTestId("settings-save");
  await save.click();

  const alert = page.getByRole("alert").filter({ hasText: "IP database settings were saved" });
  await expect(alert).toBeVisible();
  await expect(alert).toContainText("Server error. Please try again later.");
  await expect(alert).not.toContainText("reputation write failed");
  await expect(alert).toContainText("retry Save");
  expect(h.state.saves.filter((s) => s.key === "ip_dbs")).toHaveLength(1);
  expect(h.repSaves).toHaveLength(1);

  // 草稿仍在：取消源与 weekly cadence 保留，Save 仍可重试。
  await expect(page.getByRole("checkbox", { name: "IPLogs Tor exits" })).not.toBeChecked();
  await expect(page.getByLabel("Cadence for IPLogs Tor exits")).toHaveValue("weekly");
  await expect(save).toBeEnabled();

  await save.click();
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  await expect(page.getByRole("alert").filter({ hasText: "IP database settings were saved" })).toHaveCount(0);
  expect(h.repSaves).toHaveLength(2);
  const lastRep = h.repSaves.at(-1) as any;
  expect(lastRep).toMatchObject({ enabled: false, proxyClasses: ["tor", "vpn", "hosting"] });
});
