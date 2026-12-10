// domain-recheck.spec.ts —— #617 域名手动复检：健康状态、409 重试、同 ID 去重、跨 ID 并行及只读限制。
// 全部路由桩（list + check），不触真实资源。
import { test, expect, type Page } from "@playwright/test";

import { defaultVisibleColumns } from "../web/src/lib/entity-ui";
import { mockBrandingApi, mockDashboardApi, mockEntityApi, mockSettingsApi } from "./helpers";

const rows = [
  {
    id: "1",
    hostname: "recheck-a.example",
    check_status: "fail",
    cf_status: "detached",
    status: "active",
    error_status: "DNS",
    error_note: "No eligible DNS records",
    error_solution: "Check the nameservers",
    next_check_at: "2026-11-29T01:00:00.000Z",
  },
  {
    id: "2",
    hostname: "recheck-b.example",
    check_status: "unverified",
    cf_status: "detached",
    status: "active",
    error_status: "TLS",
    error_note: "No HTTP response",
    error_solution: "Check the HTTP endpoint",
    next_check_at: "2026-11-29T02:00:00.000Z",
  },
  { id: "3", hostname: "recheck-c.example", check_status: null, cf_status: "detached", status: "active" },
];

async function setup(page: Page, me: Record<string, unknown>, getRows = () => rows) {
  await mockDashboardApi(page);
  await mockSettingsApi(page);
  await mockBrandingApi(page);
  await mockEntityApi(page);
  await page.addInitScript(
    (visible) => {
      localStorage.setItem("domains.ui", "mantine");
      localStorage.setItem("entity.columns.domains.v1", JSON.stringify({ order: [], visible, widths: {} }));
      localStorage.setItem("i18nextLng", "en-US");
    },
    [...defaultVisibleColumns("domains"), "error_status", "error_note", "error_solution", "next_check_at"],
  );
  // 覆盖 mockDashboardApi 的默认 me（per 用例权限）。
  await page.route("**/api/admin/auth/me**", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, ...me }) }),
  );
  const checks: string[] = [];
  const listRequests: number[] = [0];
  await page.route("**/api/admin/domains?**", async (route) => {
    listRequests[0] += 1;
    const served = getRows();
    await route.fulfill({
      status: 200,
      json: { ok: true, total: served.length, limit: 25, offset: 0, rows: served },
    });
  });
  return { checks, listRequests };
}

const admin = { sub: "admin", role: "administrator", iat: 1, exp: 9999999999 };
const domainRow = (page: Page, hostname: string) =>
  page
    .getByTestId("entity-table")
    .getByRole("row")
    .filter({
      has: page.getByRole("link", { name: hostname, exact: true }),
    });

test("#617 DNS failure, HTTP/TLS unverified and not probed are distinguishable in the list", async ({ page }) => {
  const { checks } = await setup(page, admin);
  await page.goto("/domains");
  await expect(
    domainRow(page, "recheck-a.example").getByRole("cell", { name: "DNS check failed", exact: true }),
  ).toBeVisible();
  await expect(
    domainRow(page, "recheck-b.example").getByRole("cell", { name: "DNS resolved; HTTP/TLS unverified", exact: true }),
  ).toBeVisible();
  await expect(
    domainRow(page, "recheck-c.example").getByRole("cell", { name: "Not probed", exact: true }),
  ).toBeVisible();
  expect(checks.length).toBe(0);
});

test("#617 re-check success: POST per domain, same-id dedup, different ids allowed in parallel", async ({ page }) => {
  const { checks, listRequests } = await setup(page, admin);
  let releaseChecks!: () => void;
  const checksHeld = new Promise<void>((resolve) => {
    releaseChecks = resolve;
  });
  await page.route("**/api/admin/domains/*/check", async (route) => {
    if (route.request().method() !== "POST") throw new Error(`expected POST, got ${route.request().method()}`);
    checks.push(route.request().url());
    // 持有响应直到断言结束，避免 click 等待 disabled 解除后又发起一次合法复查。
    await checksHeld;
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        check_status: "unverified",
        error_status: null,
        error_solution: null,
        is_ssl: null,
        ssl_redirect: null,
        cloudflare_proxy: null,
        next_check_at: "2026-11-29T01:00:00.000Z",
      }),
    });
  });
  await page.goto("/domains");
  await expect(page.getByTestId("entity-table")).toContainText("recheck-a.example");
  // 同一 id 快速两次 + 另一 id 一次：稳定 in-flight 防重 → 恰好 2 次（id 1 一次、id 2 一次）。
  try {
    await page.getByTestId("row-recheck-1").click();
    await expect.poll(() => checks.length).toBe(1);
    await expect(page.getByTestId("row-recheck-1")).toBeDisabled();
    await page.getByTestId("row-recheck-1").evaluate((button: HTMLButtonElement) => button.click());
    await page.getByTestId("row-recheck-2").click();
    await expect.poll(() => checks.length).toBe(2);
    expect(checks.map((url) => new URL(url).pathname.split("/").at(-2)).sort()).toEqual(["1", "2"]);
  } finally {
    releaseChecks();
  }
  await expect(page.getByTestId("domains-recheck-error")).toHaveCount(0);
  // 成功后仅按实体范围刷新（至少一次新的列表请求），无需整页刷新。
  await expect.poll(() => listRequests[0]).toBeGreaterThan(1);
});

test("#617 409 tells the operator to retry and does not refetch the list", async ({ page }) => {
  const { checks, listRequests } = await setup(page, admin);
  await page.route("**/api/admin/domains/1/check", async (route) => {
    if (route.request().method() !== "POST") throw new Error(`expected POST, got ${route.request().method()}`);
    checks.push(route.request().url());
    await route.fulfill({
      status: 409,
      contentType: "application/json",
      body: JSON.stringify({ ok: false, status: 409, error: "Domain changed or was archived during the check" }),
    });
  });
  await page.goto("/domains");
  await expect(page.getByTestId("entity-table")).toContainText("recheck-a.example");
  const before = listRequests[0];
  await page.getByTestId("row-recheck-1").click();
  await expect.poll(() => checks.length).toBe(1);
  // 409 文案（#1148 i18n 收口后固定为 domain-changed 诊断）仍须可操作：错误提示 + 复检入口未被禁用。
  await expect(page.getByTestId("domains-recheck-error")).toContainText("Domain changed during recheck");
  await expect(page.getByTestId("row-recheck-1")).toBeEnabled();
  expect(listRequests[0]).toBe(before); // 409 不触发列表重查
});

test("#617 read-only member: re-check entry is absent and no check request is fired", async ({ page }) => {
  const { checks } = await setup(page, {
    sub: "reader",
    role: "member",
    permissions: { domains: ["read"] },
    iat: 1,
    exp: 9999999999,
  });
  await page.route("**/api/admin/domains/*/check", (route) => {
    checks.push(route.request().url());
    return route.fulfill({ status: 403, json: { ok: false, error: "Forbidden" } });
  });
  await page.goto("/domains");
  await expect(page.getByTestId("entity-table")).toContainText("recheck-a.example");
  await expect(page.getByTestId("row-recheck-1")).toHaveCount(0);
  expect(checks.length).toBe(0);
});

test("#617 re-check success: refreshed list shows new state/reason/time, unrelated rows unchanged", async ({
  page,
}) => {
  const result = {
    check_status: "unverified",
    error_status: "HTTP/TLS",
    error_note: "TLS endpoint could not be reached",
    error_solution: "Add the A record",
    next_check_at: "2026-11-29T03:00:00.000Z",
  };
  let state = rows;
  const { checks, listRequests } = await setup(page, admin, () => state);
  await page.route("**/api/admin/domains/1/check", async (route) => {
    expect(route.request().method()).toBe("POST");
    checks.push(route.request().url());
    state = state.map((row) => (row.id === "1" ? { ...row, ...result } : row));
    await route.fulfill({ status: 200, json: { ok: true, ...result } });
  });
  await page.goto("/domains");
  const target = domainRow(page, "recheck-a.example");
  const neighbor = domainRow(page, "recheck-b.example");
  const notProbed = domainRow(page, "recheck-c.example");
  const exactCells = (row: ReturnType<typeof domainRow>, values: string[]) =>
    Promise.all(values.map((name) => expect(row.getByRole("cell", { name, exact: true })).toBeVisible()));
  const neighborValues = [
    "DNS resolved; HTTP/TLS unverified",
    "TLS",
    "No HTTP response",
    "Check the HTTP endpoint",
    "2026-11-29T02:00:00.000Z",
  ];
  await exactCells(target, [
    "DNS check failed",
    "DNS",
    "No eligible DNS records",
    "Check the nameservers",
    "2026-11-29T01:00:00.000Z",
  ]);
  await exactCells(neighbor, neighborValues);
  await exactCells(notProbed, ["Not probed"]);
  const before = listRequests[0];
  await page.getByTestId("row-recheck-1").click();
  await expect.poll(() => checks.length).toBe(1);
  await expect.poll(() => listRequests[0]).toBeGreaterThan(before);
  await exactCells(target, [
    "DNS resolved; HTTP/TLS unverified",
    result.error_status,
    result.error_note,
    result.error_solution,
    result.next_check_at,
  ]);
  await expect(target.getByRole("cell", { name: "DNS check failed", exact: true })).toHaveCount(0);
  await exactCells(neighbor, neighborValues);
  await exactCells(notProbed, ["Not probed"]);
});
