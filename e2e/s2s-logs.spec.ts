import { expect, test, type Page } from "@playwright/test";
import { mockSettingsApi } from "./helpers";

// #1549 follow-up：S2S 日志页已双语化，本 spec 的断言沿用英文文案，固定 en-US。
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("i18nextLng", "en-US"));
});

async function open(page: Page) {
  await page.route("**/api/admin/auth/me**", (r) => r.fulfill({ json: { ok: true, sub: "admin", exp: 9999999999 } }));
  await mockSettingsApi(page);
  await page.goto("/maintenance/logs");
  // #1547：Logs Tab 改为 WAI-ARIA role=tab（保留同一可访问名）。
  await page.getByRole("tab", { name: "S2S postbacks", exact: true }).click();
}
const task = {
  id: 3,
  createdAt: "2026-11-10T00:00:00.000Z",
  entityType: "campaign_id",
  entityId: "7",
  destination: "https://partner.example",
  method: "POST",
  status: 503,
  error: "http_error",
  state: "retry_pending",
  attempts: 1,
  queueState: null,
  conversionId: "conversion-1",
  availableAt: "2026-11-10T00:01:00.000Z",
  deliveredAt: null,
};
const queueSummary = { total: 3, waiting: 1, retry_pending: 1, in_flight: 0, delivered: 1, failed: 0 };

test("#272 task/attempt views show safe rows, full summaries, cursor navigation and filter reset", async ({ page }) => {
  const requests: URL[] = [];
  let refreshed = false;
  await page.route("**/api/admin/logs/s2s**", (route) => {
    const url = new URL(route.request().url());
    requests.push(url);
    const queue = url.pathname.endsWith("/queue");
    const cursor = url.searchParams.get("before_id");
    return route.fulfill({
      json: {
        ok: true,
        rows: queue
          ? [
              {
                ...task,
                id: cursor ? 1 : refreshed ? 4 : 3,
                conversionId: refreshed ? "new-conversion" : task.conversionId,
              },
            ]
          : [{ ...task, id: 9, state: "succeeded", status: 204, error: null, queueState: "delivered" }],
        nextCursor: cursor || !queue ? null : 2,
        summary: queue ? { ...queueSummary, total: refreshed ? 4 : 3 } : { total: 2, succeeded: 1, failed: 1 },
      },
    });
  });
  await open(page);
  await expect(page.getByTestId("s2s-summary-total")).toHaveText(/Tasks\s*3/);
  await expect(page.getByTestId("s2s-table")).toContainText("https://partner.example");
  await expect(page.getByTestId("s2s-table")).toContainText("Retry pending");
  await expect(page.getByTestId("s2s-table")).toContainText("conversion-1");
  await page.getByRole("button", { name: "Next page", exact: true }).click();
  await expect.poll(() => requests.at(-1)?.searchParams.get("before_id")).toBe("2");
  await expect(page.getByTestId("s2s-summary-total")).toHaveText(/Tasks\s*3/);
  refreshed = true;
  const refreshResponse = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname.endsWith("/s2s/queue") && !new URL(response.url()).searchParams.has("before_id"),
  );
  await page.getByRole("button", { name: "Refresh S2S logs" }).click();
  await refreshResponse;
  await expect(page.getByTestId("s2s-summary-total")).toHaveText(/Tasks\s*4/);
  await expect(page.getByTestId("s2s-table")).toContainText("new-conversion");
  await page.getByRole("button", { name: "Next page", exact: true }).click();
  await page.getByRole("button", { name: "Previous page", exact: true }).click();
  await expect(page.getByRole("button", { name: "Previous page", exact: true })).toBeDisabled();
  await page.getByRole("button", { name: "Next page", exact: true }).click();
  await page.getByLabel("Entity type").selectOption("campaign_id");
  await page.getByLabel("Entity ID", { exact: true }).fill("7");
  await page.getByLabel("From date (UTC)").fill("2026-11-10");
  await page.getByLabel("Before date (UTC)").fill("2026-11-11");
  await page.getByLabel("Delivery state").selectOption("retry_pending");
  await page.getByRole("button", { name: "Apply filters" }).click();
  await expect.poll(() => requests.at(-1)?.searchParams.get("state")).toBe("retry_pending");
  expect(requests.at(-1)?.searchParams.get("before_id")).toBeNull();
  expect(requests.at(-1)?.searchParams.get("since")).toBe("2026-11-10T00:00:00.000Z");
  expect(requests.at(-1)?.searchParams.get("entity_id")).toBe("7");
  await page.getByRole("button", { name: "Attempt history", exact: true }).click();
  await expect(page.getByTestId("s2s-summary-total")).toHaveText(/Attempts\s*2/);
  await expect(page.getByTestId("s2s-table")).toContainText("Succeeded");
  expect(requests.at(-1)?.searchParams.has("state")).toBe(false);
  await page.getByRole("button", { name: "Refresh S2S logs" }).click();
  await expect(page.getByTestId("s2s-summary-total")).toHaveText(/Attempts\s*2/);
});

test("#272 failed reads never appear as zeros, and retry / empty / loading states work", async ({ page }) => {
  let fail = true;
  await page.route("**/api/admin/logs/s2s**", (route) =>
    route.fulfill({
      status: fail ? 502 : 200,
      json: fail
        ? { ok: false, error: "S2S logs unavailable" }
        : { ok: true, rows: [], nextCursor: null, summary: queueSummary },
    }),
  );
  await open(page);
  const errorNotice = page.getByTestId("query-error-log");
  await expect(errorNotice).toContainText("Unable to load the log");
  // 错误态只展示安全原因，不回显上游原始 error.message（#1641 Step 5）。
  await expect(errorNotice).not.toContainText("S2S logs unavailable");
  await expect(page.getByTestId("s2s-summary")).toHaveCount(0);
  await expect(page.getByText("No delivery tasks match these filters.")).toHaveCount(0);
  fail = false;
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(page.getByText("No delivery tasks match these filters.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Next page", exact: true })).toBeDisabled();
  await page.route("**/api/admin/logs/s2s**", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 700));
    await route.fulfill({
      json: { ok: true, rows: [], nextCursor: null, summary: { total: 0, succeeded: 0, failed: 0 } },
    });
  });
  await page.getByRole("button", { name: "Attempt history", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("Loading");
  await expect(page.getByText("No delivery attempts match these filters.")).toBeVisible();
  await expect(page.getByTestId("s2s-summary-total")).toHaveText(/Attempts\s*0/);
});
