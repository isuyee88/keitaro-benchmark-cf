import { test, expect, type Page, type Route } from "@playwright/test";
import { mockSettingsApi } from "./helpers";

async function insertionApi(page: Page) {
  const source = {
    id: "21",
    name: "Shared template",
    campaign_id: "9",
    campaign_name: "Source Campaign",
    schema_type: "redirect",
    landing_offer_mode: "independent",
    schema_mode: "independent",
  };
  let copies: Array<Record<string, unknown>> = [];
  const control = {
    fail: false,
    unknown: false,
    hold: false,
    catalogueFail: false,
    writes: [] as unknown[],
    queries: [] as URL[],
    held: null as Route | null,
  };
  await mockSettingsApi(page);
  await page.route("**/api/**", async (route) => {
    if (new URL(route.request().url()).pathname === "/api/admin/notifications")
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, generatedAt: "2026-01-01T00:00:00.000Z", limit: 20, items: [] }),
      });
    const request = route.request();
    const url = new URL(request.url());
    const json = (body: unknown, status = 200) => route.fulfill({ status, json: body });
    if (url.pathname.includes("settings")) return route.fallback();
    if (url.pathname === "/api/admin/auth/me")
      return json({ ok: true, sub: "admin", role: "administrator", iat: 1, exp: 9999999999 });
    if (url.pathname === "/api/admin/flows/favourites/catalog") {
      control.queries.push(url);
      if (control.catalogueFail) return json({ ok: false, error: "Catalogue unavailable" }, 503);
      const query = url.searchParams.get("q");
      const pageNumber = Number(url.searchParams.get("page"));
      return json({
        ok: true,
        rows:
          query === "missing"
            ? []
            : [
                {
                  ...source,
                  id: pageNumber === 2 ? "22" : "21",
                  name: pageNumber === 2 ? "Second template" : "Shared template",
                },
              ],
        total: query === "missing" ? 0 : query ? 1 : 21,
        page: pageNumber,
        page_size: 20,
      });
    }
    if (url.pathname === "/api/admin/flows/favourites/insert") {
      control.writes.push(request.postDataJSON());
      if (control.unknown) return route.abort("failed");
      if (control.fail) return json({ ok: false, error: "Source changed; select it again" }, 409);
      copies = [
        {
          id: "99",
          campaign_id: "1",
          name: "Shared template (copy)",
          state: "inactive",
          is_default: 0,
          is_favourite: 0,
          created_at: "",
          updated_at: "",
        },
      ];
      if (control.hold) {
        control.held = route;
        return;
      }
      return json({ ok: true, row: copies[0], monitoring_tasks_copied: 2 });
    }
    if (url.pathname === "/api/admin/flows") {
      const rows = url.searchParams.get("favourite") === "1" ? [] : copies;
      return json({ ok: true, rows, total: rows.length, limit: 100, offset: 0 });
    }
    if (url.pathname === "/api/admin/campaigns/1")
      return json({ ok: true, row: { id: "1", name: "Target Campaign", state: "inactive" } });
    if (url.pathname === "/api/admin/flows/99")
      return json({
        ok: true,
        row: { ...copies[0], landing_offer_mode: "independent", schema_rows: [], landing_pool: [], offer_pool: [] },
      });
    if (url.pathname.includes("monitoring-tasks")) return json({ ok: true, tasks: [] });
    return json({ ok: true, rows: [], total: 0, limit: 100, offset: 0, templates: {}, logo: null, favicon: null });
  });
  return control;
}

test("#259 searches and pages shared favourites, inserts an inactive copy and refreshes the Campaign", async ({
  page,
}) => {
  const control = await insertionApi(page);
  await page.goto("/campaigns/1");
  await page.getByLabel("Favourite flows", { exact: true }).check();
  await expect(page.getByText("No favourite flows in this Campaign.", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Insert favourite", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Insert favourite Flow" });
  await expect(dialog.getByText("Source Campaign", { exact: true })).toBeVisible();
  await expect(dialog.getByText("Independent pools", { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "Next page" }).click();
  await expect(dialog.getByText("Second template", { exact: true })).toBeVisible();
  await dialog.getByLabel("Search favourite flows").fill("Shared & test");
  await dialog.getByRole("button", { name: "Search", exact: true }).click();
  await expect.poll(() => control.queries.at(-1)?.searchParams.get("q")).toBe("Shared & test");
  expect(control.queries.at(-1)?.searchParams.get("page")).toBe("1");
  await dialog.getByRole("radio", { name: "Select Shared template" }).check();
  await dialog.getByRole("button", { name: "Insert Flow", exact: true }).click();
  await expect(dialog.getByRole("status")).toContainText("2 monitoring tasks copied and paused");
  expect(control.writes).toEqual([{ source_flow_id: "21", target_campaign_id: "1" }]);
  await dialog.getByRole("button", { name: "Done", exact: true }).click();
  await expect(page.getByLabel("Favourite flows", { exact: true })).not.toBeChecked();
  await expect(page.getByTestId("campaign-flow-row-99")).toContainText("Shared template (copy)");
  await page.reload();
  await expect(page.getByTestId("campaign-flow-row-99")).toContainText("Inactive");
  await page.getByRole("button", { name: "Insert favourite", exact: true }).click();
  await expect(dialog.getByRole("radio", { name: "Select Shared template" })).not.toBeChecked();
});

test("#259 failed insert keeps the selection and search when the chooser is reopened", async ({ page }) => {
  const control = await insertionApi(page);
  control.fail = true;
  await page.goto("/campaigns/1");
  await page.getByRole("button", { name: "Insert favourite", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Insert favourite Flow" });
  await dialog.getByLabel("Search favourite flows").fill("Shared");
  await dialog.getByRole("button", { name: "Search", exact: true }).click();
  await dialog.getByRole("radio", { name: "Select Shared template" }).check();
  await dialog.getByRole("button", { name: "Insert Flow", exact: true }).click();
  await expect(dialog.getByRole("alert")).toContainText("Source changed");
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await page.getByRole("button", { name: "Insert favourite", exact: true }).click();
  await expect(dialog.getByLabel("Search favourite flows")).toHaveValue("Shared");
  await expect(dialog.getByRole("radio", { name: "Select Shared template" })).toBeChecked();
  expect(control.writes).toHaveLength(1);
});

test("#259 a pending insert prevents duplicate submission and closing the chooser", async ({ page }) => {
  const control = await insertionApi(page);
  control.hold = true;
  await page.goto("/campaigns/1");
  await page.getByRole("button", { name: "Insert favourite", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Insert favourite Flow" });
  await dialog.getByRole("radio", { name: "Select Shared template" }).check();
  await dialog.getByRole("button", { name: "Insert Flow", exact: true }).click();
  await expect(dialog.getByRole("button", { name: "Inserting…", exact: true })).toBeDisabled();
  await dialog.getByRole("button", { name: "关闭" }).click();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeVisible();
  expect(control.writes).toHaveLength(1);
  await expect.poll(() => control.held !== null).toBe(true);
  await control.held!.fulfill({
    json: { ok: true, row: { id: "99", campaign_id: "1", name: "Shared template (copy)" }, monitoring_tasks_copied: 0 },
  });
  await expect(dialog.getByRole("link", { name: "Open inserted Flow" })).toHaveAttribute("href", "/flows/99");
});

test("#259 unknown write results are not retried and require checking the Campaign", async ({ page }) => {
  const control = await insertionApi(page);
  control.unknown = true;
  await page.goto("/campaigns/1");
  await page.getByLabel("Favourite flows", { exact: true }).check();
  await page.getByRole("button", { name: "Insert favourite", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Insert favourite Flow" });
  await dialog.getByRole("radio", { name: "Select Shared template" }).check();
  await dialog.getByRole("button", { name: "Insert Flow", exact: true }).click();
  await expect(dialog.getByRole("alert")).toContainText("The insert result is unknown");
  await expect(dialog.getByRole("button", { name: "Insert Flow", exact: true })).toBeDisabled();
  expect(control.writes).toHaveLength(1);
  await dialog.getByRole("button", { name: "Check Campaign flows", exact: true }).click();
  await expect(dialog).not.toBeVisible();
  await expect(page.getByLabel("Favourite flows", { exact: true })).not.toBeChecked();
  await page.getByRole("button", { name: "Insert favourite", exact: true }).click();
  await expect(dialog.getByRole("button", { name: "Insert Flow", exact: true })).toBeDisabled();
  expect(control.writes).toHaveLength(1);
});

test("#259 catalogue errors can be retried and an empty search has its own message", async ({ page }) => {
  const control = await insertionApi(page);
  control.catalogueFail = true;
  await page.goto("/campaigns/1");
  await page.getByRole("button", { name: "Insert favourite", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Insert favourite Flow" });
  await expect(dialog.getByRole("alert")).toContainText("Catalogue unavailable");
  control.catalogueFail = false;
  await dialog.getByRole("button", { name: "Retry favourites", exact: true }).click();
  await expect(dialog.getByText("Shared template", { exact: true })).toBeVisible();
  await dialog.getByLabel("Search favourite flows").fill("missing");
  await dialog.getByRole("button", { name: "Search", exact: true }).click();
  await expect(dialog.getByText("No favourite flows match this search.", { exact: true })).toBeVisible();
});
