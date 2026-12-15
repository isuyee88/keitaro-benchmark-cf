import { test, expect, type Page } from "@playwright/test";

import { seedLocale } from "./helpers";

// #141 余项：ClickLog 排序入 URL——切换排序 → URL sort/order 更新 → reload 恢复同排序
// 并原样透传给 API → 后退恢复上一排序；与筛选（filters 键）共存；非法白名单外键忽略。
// 断言质量参照 report-url-state.spec：URL 状态 + 发给 API 的请求参数双向核对。

async function mockClicks(page: Page) {
  await seedLocale(page);
  const requests: URL[] = [];
  await page.route("**/api/admin/clicks**", async (route) => {
    requests.push(new URL(route.request().url()));
    await route.fulfill({ json: { ok: true, rows: [], has_more: false, next_before: null } });
  });
  await page.route("**/api/runtime/currency", (route) => route.fulfill({ json: { currency: "USD" } }));
  return requests;
}

test("click log sort travels through URL and survives reload and back", async ({ page }) => {
  const requests = await mockClicks(page);
  await page.goto("/reports/clicks");
  await expect(page.getByTestId("click-table")).toBeVisible();
  expect(requests[0].searchParams.get("sort")).toBeNull();

  // 升序：URL 与请求同时出现 sort=country&order=asc。
  await page.getByRole("button", { name: "Sort by Country flag" }).click();
  await expect.poll(() => new URL(page.url()).searchParams.get("sort")).toBe("country");
  await expect.poll(() => new URL(page.url()).searchParams.get("order")).toBe("asc");
  await expect.poll(() => requests.at(-1)?.searchParams.get("sort")).toBe("country");
  await expect.poll(() => requests.at(-1)?.searchParams.get("order")).toBe("asc");

  // 切倒序：URL 与请求同改为 desc。
  await page.getByRole("button", { name: "Sort by Country flag" }).click();
  await expect.poll(() => new URL(page.url()).searchParams.get("order")).toBe("desc");
  await expect.poll(() => requests.at(-1)?.searchParams.get("order")).toBe("desc");

  // reload 恢复同排序：请求仍带 sort=country&order=desc。
  await page.reload();
  await expect(page.getByTestId("click-table")).toBeVisible();
  await expect.poll(() => requests.at(-1)?.searchParams.get("sort")).toBe("country");
  await expect.poll(() => requests.at(-1)?.searchParams.get("order")).toBe("desc");

  // 后退恢复上一排序状态（asc 那一步）。
  await page.goBack();
  await expect.poll(() => new URL(page.url()).searchParams.get("order")).toBe("asc");
  await expect.poll(() => requests.at(-1)?.searchParams.get("order")).toBe("asc");
});

test("sort survives filter changes and combined state reaches the API", async ({ page }) => {
  const requests = await mockClicks(page);
  await page.goto("/reports/clicks?sort=country&order=desc");
  await expect(page.getByTestId("click-table")).toBeVisible();

  // 分享链接直达：排序从 URL 恢复并透传 API。
  await expect.poll(() => requests.at(-1)?.searchParams.get("sort")).toBe("country");
  await expect.poll(() => requests.at(-1)?.searchParams.get("order")).toBe("desc");

  // 应用筛选：writeLogQuery 只替换自有键，sort/order 保留；请求同时携带两者。
  await page.getByTestId("filters").click();
  const dialog = page.getByRole("dialog", { name: "Filters" });
  await dialog.getByRole("button", { name: "Add filter", exact: true }).click();
  await dialog.getByLabel("Filter field 1", { exact: true }).selectOption("cost");
  await dialog.getByLabel("Filter value 1", { exact: true }).fill("1");
  await dialog.getByRole("button", { name: "Apply", exact: true }).click();
  await expect.poll(() => new URL(page.url()).searchParams.get("filters")).not.toBeNull();
  await expect.poll(() => new URL(page.url()).searchParams.get("sort")).toBe("country");
  await expect.poll(() => requests.at(-1)?.searchParams.get("sort")).toBe("country");
  await expect.poll(() => requests.at(-1)?.searchParams.get("order")).toBe("desc");
  // 等待"末次请求同时携带 filters 与 sort"（避免中间 poll 命中应用前的旧请求）。
  await expect
    .poll(() => {
      const last = requests.at(-1);
      if (!last?.searchParams.has("filters")) return null;
      return {
        sort: last.searchParams.get("sort"),
        order: last.searchParams.get("order"),
        rules: JSON.parse(last.searchParams.get("filters")!) as Array<Record<string, unknown>>,
      };
    })
    .toEqual({ sort: "country", order: "desc", rules: [{ field: "cost", operator: "EQUALS", values: ["1"] }] });
});

test("non-whitelisted or malformed sort params are ignored, not forwarded", async ({ page }) => {
  const requests = await mockClicks(page);
  // blob7 是原始 AE 列名，不在 API 白名单；order 非法同样忽略——不得让陈旧书签触发 400。
  await page.goto("/reports/clicks?sort=blob7&order=down");
  await page.waitForTimeout(300);
  await expect(page.getByTestId("click-table")).toBeVisible();
  expect(requests.some((u) => u.searchParams.get("sort") !== null)).toBe(false);
  expect(requests.some((u) => u.searchParams.get("order") !== null)).toBe(false);
});

// #141-B：ConversionLog 服务端排序——同一 URL 契约（sort/order），reload 恢复并透传 API。
test("conversion log sort travels through URL and survives reload", async ({ page }) => {
  await seedLocale(page);
  const requests: URL[] = [];
  await page.route("**/api/admin/conversions**", async (route) => {
    requests.push(new URL(route.request().url()));
    await route.fulfill({
      json: {
        ok: true,
        since: "",
        limit: 25,
        rows: [
          {
            conversionId: "conv-1",
            clickId: "k1",
            status: "approved",
            revenue: 5,
            currency: "USD",
            createdAt: "2026-11-03T10:00:00.000Z",
          },
          {
            conversionId: "conv-2",
            clickId: "k2",
            status: "rejected",
            revenue: 1,
            currency: "USD",
            createdAt: "2026-11-03T09:00:00.000Z",
          },
        ],
        next_before: null,
      },
    });
  });
  await page.route("**/api/runtime/currency", (route) => route.fulfill({ json: { currency: "USD" } }));
  await page.goto("/reports/conversions");
  await expect(page.getByTestId("conversion-table")).toBeVisible();
  expect(requests[0].searchParams.get("sort")).toBeNull();

  // Revenue 升序：URL 与请求同时出现 sort=revenue&order=asc。
  await page.getByRole("button", { name: "Sort by Revenue" }).click();
  await expect.poll(() => new URL(page.url()).searchParams.get("sort")).toBe("revenue");
  await expect.poll(() => new URL(page.url()).searchParams.get("order")).toBe("asc");
  await expect.poll(() => requests.at(-1)?.searchParams.get("sort")).toBe("revenue");
  await expect.poll(() => requests.at(-1)?.searchParams.get("order")).toBe("asc");

  // reload 恢复同排序：请求仍带 sort=revenue&order=asc。
  await page.reload();
  await expect(page.getByTestId("conversion-table")).toBeVisible();
  await expect.poll(() => requests.at(-1)?.searchParams.get("sort")).toBe("revenue");
  await expect.poll(() => requests.at(-1)?.searchParams.get("order")).toBe("asc");
});
