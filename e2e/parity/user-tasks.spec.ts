import { test, expect, type Page, type Route } from "@playwright/test";

import { pickRelation, seedLocale } from "../helpers";
import { mockParityApi, stabilize } from "./fixtures";

// M6.5 PA-10：10 条标准用户任务（脚本化复跑）。
// 每条任务只走 UI 主路径 + 一个关键确认点；接口用内存桩，任务之间互相独立。
// 阻断判定：控制台 error、被踢回登录页、任务断言失败，任一出现即该任务失败。

interface Row {
  id: string;
  name: string;
  created_at: string;
  updated_at: string;
  [key: string]: unknown;
}

const NOW = "2026-11-04T12:00:00.000Z";

function row(id: string, patch: Record<string, unknown> = {}): Row {
  return { id, name: "", created_at: NOW, updated_at: NOW, ...patch };
}

/** 有状态的 collection/item 桩：覆盖 mockParityApi 的固定实体列表。 */
async function statefulEntity(
  page: Page,
  name: string,
  initial: Row[],
  extra: (body: Record<string, unknown>) => Record<string, unknown> = () => ({}),
): Promise<Row[]> {
  const store = [...initial];
  let seq = initial.length;
  const fulfill = (r: Route, status: number, body: unknown) =>
    r.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });

  await page.route(new RegExp(`/api/admin/${name}/([^/?]+)(\\?.*)?$`), async (r) => {
    const id = decodeURIComponent(new URL(r.request().url()).pathname.split("/").pop()!);
    const idx = store.findIndex((x) => x.id === id);
    if (idx === -1) return fulfill(r, 404, { ok: false, status: 404, error: "not found" });
    const method = r.request().method();
    if (method === "DELETE") {
      store.splice(idx, 1);
      return fulfill(r, 200, { ok: true, archived: true });
    }
    if (method === "PUT") {
      const body = (await r.request().postDataJSON()) as Record<string, unknown>;
      store[idx] = { ...store[idx], ...body } as Row;
      return fulfill(r, 200, { ok: true, row: store[idx] });
    }
    return fulfill(r, 200, { ok: true, row: store[idx] });
  });

  await page.route(new RegExp(`/api/admin/${name}(\\?.*)?$`), async (r) => {
    if (r.request().method() === "POST") {
      const body = (await r.request().postDataJSON()) as Record<string, unknown>;
      seq++;
      const created = row(name === "flows" ? String(seq) : `${name.slice(0, -1)}-${seq}`, { ...extra(body), ...body });
      store.push(created);
      return fulfill(r, 201, { ok: true, row: created, ...(name === "flows" ? { monitoring_tasks: [] } : {}) });
    }
    return fulfill(r, 200, { ok: true, rows: store, limit: 200, offset: 0 });
  });

  return store;
}

function watchConsole(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  // 未捕获异常可能不产生 console error，单独收集。
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  return errors;
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    if (window.top !== window) return;
    const key = "pa-task-interactions";
    const saved = sessionStorage.getItem(key);
    const snapshot = saved
      ? (JSON.parse(saved) as {
          metrics: { clicks: number; inputs: number; changes: number; pointerPathPx: number };
          previous: { x: number; y: number };
        })
      : { metrics: { clicks: 0, inputs: 0, changes: 0, pointerPathPx: 0 }, previous: { x: 0, y: 0 } };
    const { metrics } = snapshot;
    Object.defineProperty(window, "__paTaskMetrics", { value: metrics });
    window.addEventListener("pagehide", () => sessionStorage.setItem(key, JSON.stringify(snapshot)));
    document.addEventListener(
      "pointermove",
      (event) => {
        if (!event.isTrusted || event.pointerType !== "mouse") return;
        metrics.pointerPathPx += Math.hypot(event.clientX - snapshot.previous.x, event.clientY - snapshot.previous.y);
        snapshot.previous = { x: event.clientX, y: event.clientY };
      },
      true,
    );
    document.addEventListener(
      "click",
      (event) => {
        if (event.isTrusted && event.detail > 0) metrics.clicks++;
      },
      true,
    );
    document.addEventListener("input", () => metrics.inputs++, true);
    document.addEventListener("change", () => metrics.changes++, true);
  });
});

test.afterEach(async ({ page }, info) => {
  if (info.status !== "passed") return;
  const metrics = await page.evaluate(() => Reflect.get(window, "__paTaskMetrics"));
  const evidence = { task: info.title, viewport: page.viewportSize(), environment: "local-mocked-ui", metrics };
  await info.attach("task-interactions", { contentType: "application/json", body: JSON.stringify(evidence) });
  console.log(JSON.stringify(evidence));
});

test.describe("M6.5 PA-10 用户任务", () => {
  test("任务 01 · 登录并进入 Dashboard", async ({ page }) => {
    const errors = watchConsole(page);
    await mockParityApi(page);
    await page.route("**/api/admin/auth/login", (r) =>
      r.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, token: "task-token", token_type: "Bearer", expires_in: 43200 }),
      }),
    );
    await stabilize(page);
    await test.step("打开登录页", async () => {
      await page.goto("/login");
      await expect(page.getByRole("heading", { name: "管理员登录", exact: true })).toBeVisible();
    });
    await test.step("输入凭据并登录", async () => {
      await page.getByLabel("用户名").fill("admin");
      await page.getByLabel("密码").fill("unused-in-stub");
      await page.getByRole("button", { name: "登录", exact: true }).click();
    });
    await test.step("落到 Dashboard", async () => {
      // /\/$/ 也会匹配 /login/，改为断言 pathname 精确为根路径。
      await expect.poll(() => new URL(page.url()).pathname).toBe("/");
      await expect(page.getByRole("heading", { name: "Dashboard", exact: true })).toBeVisible();
      await expect(page.getByTestId("panel-campaignId")).toBeVisible();
    });
    expect(errors).toEqual([]);
  });

  test("任务 02 · 新建 Offer 并出现在列表", async ({ page }) => {
    const errors = watchConsole(page);
    await mockParityApi(page);
    await statefulEntity(page, "offers", [], (b) => ({
      url: b.url ?? "",
      currency: b.currency ?? "USD",
      status: "active",
    }));
    await stabilize(page);
    await test.step("进入 Offers 并新建", async () => {
      await page.goto("/offers");
      await page.getByTestId("object-create").click();
      await expect(page.getByRole("heading", { name: "Create Offer", exact: true })).toBeVisible();
    });
    await test.step("填写名称与 URL", async () => {
      await page.getByLabel("Offer name").fill("Task Offer");
      await page.getByLabel("URL").fill("https://example.com/task");
      await page.getByRole("button", { name: "Create", exact: true }).click();
    });
    await test.step("回列表可见", async () => {
      await expect(page).toHaveURL(/\/offers$/);
      await expect(page.getByRole("link", { name: "Task Offer" })).toBeVisible();
    });
    expect(errors).toEqual([]);
  });

  test("任务 03 · 编辑 Offer 名称并保存", async ({ page }) => {
    const errors = watchConsole(page);
    await mockParityApi(page);
    await statefulEntity(page, "offers", [row("offer-task-1", { name: "Old Name", url: "https://example.com/old" })]);
    page.on("dialog", (d) => void d.accept());
    await stabilize(page);
    await test.step("打开 Offer 详情", async () => {
      await page.goto("/offers/offer-task-1");
      await expect(page.getByRole("heading", { name: "Offer #offer-task-1", exact: true })).toBeVisible();
    });
    await test.step("改名并保存", async () => {
      await page.getByLabel("Offer name").fill("New Name");
      await page.getByRole("button", { name: "Save", exact: true }).click();
      // #1148 E3：整页编辑器保存后停留（仅新建返回列表），因此保存成功以通知 + 仍停留在该对象为证。
      await expect(page.getByText("Offer saved", { exact: true })).toBeVisible();
      await expect(page).toHaveURL(/\/offers\/offer-task-1$/);
    });
    await test.step("列表显示新名称", async () => {
      await page.getByTestId("app-sidebar").locator('a[href="/offers"]').click();
      await expect(page).toHaveURL(/\/offers$/);
      await expect(page.getByRole("link", { name: "New Name" })).toBeVisible();
    });
    expect(errors).toEqual([]);
  });

  test("任务 04 · 删除 Offer 后从列表消失", async ({ page }) => {
    const errors = watchConsole(page);
    await mockParityApi(page);
    const offers = await statefulEntity(page, "offers", [
      row("offer-task-2", { name: "Doomed Offer", url: "https://example.com/doomed" }),
    ]);
    // #1148 E3：整页 Offer 编辑器不再提供行内 Delete（归档走列表批量操作），因此任务改走列表主路径：
    // 选中行 → 批量 Delete（二次确认）→ 列表消失 + 空态。删除仍是归档语义，可从 Archive 恢复。
    await page.route("**/api/admin/offers/bulk-delete", async (r) => {
      const { ids } = (await r.request().postDataJSON()) as { ids: string[] };
      const removed = new Set(ids);
      for (let index = offers.length - 1; index >= 0; index -= 1) {
        if (removed.has(offers[index].id)) offers.splice(index, 1);
      }
      return r.fulfill({ json: { ok: true, updated: ids.length, failed: [] } });
    });
    await stabilize(page);
    await test.step("打开 Offers 并选中目标行", async () => {
      await page.goto("/offers");
      const target = page
        .getByTestId("entity-table")
        .getByRole("row")
        .filter({ has: page.getByRole("link", { name: "Doomed Offer" }) });
      await target.getByRole("checkbox").check();
      await expect(page.getByTestId("offers-bulk-delete")).toBeVisible();
    });
    await test.step("确认删除（归档语义）", async () => {
      await page.getByTestId("offers-bulk-delete").click();
      await page.getByRole("button", { name: /^(Archive|归档)$/ }).click();
    });
    await test.step("列表不再出现", async () => {
      await expect(page.getByRole("link", { name: "Doomed Offer" })).toHaveCount(0);
      // 空列表保留一行可见空态（M6.5 M-3），因此断言空态行而不是“tbody 无行”。
      await expect(page.getByTestId("entity-empty")).toBeVisible();
    });
    expect(errors).toEqual([]);
  });

  test("任务 05 · 在 Campaign 列表按名称搜索", async ({ page }) => {
    const errors = watchConsole(page);
    await mockParityApi(page);
    await stabilize(page);
    await test.step("打开 Campaigns", async () => {
      await page.goto("/campaigns");
      await expect(page.getByRole("link", { name: "Demo Campaign One" })).toBeVisible();
      await expect(page.getByRole("link", { name: "Demo Campaign Two" })).toBeVisible();
    });
    await test.step("输入搜索词", async () => {
      await page.getByTestId("object-list-campaigns").getByRole("textbox").first().fill("Two");
    });
    await test.step("只剩匹配行", async () => {
      await expect(page.getByRole("link", { name: "Demo Campaign Two" })).toBeVisible();
      await expect(page.getByRole("link", { name: "Demo Campaign One" })).toHaveCount(0);
      // #46 起表内含 Σ 聚合尾行，行计数排除它。
      await expect(page.getByTestId("campaigns-table").locator("tbody tr")).toHaveCount(1);
    });
    expect(errors).toEqual([]);
  });

  test("任务 06 · 新建 Campaign 并设置默认 Offer", async ({ page }) => {
    const errors = watchConsole(page);
    const { unmocked } = await mockParityApi(page);
    const campaigns = await statefulEntity(page, "campaigns", [], () => ({ state: "active", list_mode: "blacklist" }));
    await page.route("**/api/admin/tracking-links", async (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      const { campaignId } = route.request().postDataJSON() as { campaignId: string };
      if (!campaigns.some((campaign) => campaign.id === campaignId)) {
        return route.fulfill({ status: 404, json: { ok: false, error: "Campaign not found" } });
      }
      return route.fulfill({
        json: { ok: true, campaignId, url: `https://tracker.example/c/${campaignId}`, token: null },
      });
    });
    await stabilize(page);
    await test.step("进入 Campaigns 并新建", async () => {
      await page.goto("/campaigns");
      await page.getByTestId("campaigns-create").click();
      await expect(page.getByTestId("campaign-editor")).toBeVisible();
      await expect(page.getByLabel("Campaign name")).toBeVisible();
    });
    await test.step("填写名称与默认 Offer", async () => {
      await page.getByLabel("Campaign name").fill("Task Campaign");
      await page.getByRole("button", { name: "Tracking", exact: true }).click();
      await pickRelation(page, "默认 Offer", "Demo Offer One");
      await page.getByTestId("entity-form-submit").click();
    });
    await test.step("列表可见并回读默认 Offer", async () => {
      await expect(page).toHaveURL(/\/campaigns$/);
      await expect(page.getByRole("link", { name: "Task Campaign" })).toBeVisible();
      await page.getByRole("link", { name: "Task Campaign" }).click();
      await page.getByRole("button", { name: "Tracking", exact: true }).click();
      await expect(page.getByLabel("默认 Offer")).toHaveValue("Demo Offer One");
    });
    expect(unmocked).toEqual([]);
    expect(errors).toEqual([]);
  });

  test("任务 07 · 新建 Flow 并关联 Campaign", async ({ page }) => {
    const errors = watchConsole(page);
    await mockParityApi(page);
    await statefulEntity(page, "flows", [], () => ({ state: "active", weight: 100, position: 0 }));
    await stabilize(page);
    await test.step("进入 Flows 并新建", async () => {
      await page.goto("/flows");
      await page.getByTestId("object-create").click();
      await expect(page.getByRole("heading", { name: "Create Flow", exact: true })).toBeVisible();
    });
    await test.step("填写名称与 Campaign", async () => {
      await page.getByLabel("Flow name").fill("Task Flow");
      // #73：flows 的 campaign_id/offer_id/landing_id 改 entityRef 下拉（手填 ID 历史值仍可选）。
      await pickRelation(page, "Campaign", "Demo Campaign One");
      await page.getByRole("button", { name: "Apply", exact: true }).click();
    });
    await test.step("列表可见新 Flow", async () => {
      await expect(page).toHaveURL(/\/flows$/);
      await expect(page.getByRole("link", { name: "Task Flow" })).toBeVisible();
      await expect(page.locator("[data-testid=entity-table]")).toContainText("camp-demo-1");
    });
    expect(errors).toEqual([]);
  });

  test("任务 08 · 创建报表并导出 CSV", async ({ page }) => {
    const errors = watchConsole(page);
    await mockParityApi(page);
    // 报表创建页的分组/创建按钮是 i18n 文案（report.create.*）；本任务沿用英文 UI 契约，
    // 因此显式固定 en-US（应用默认跟随浏览器 locale，Playwright 配置为 zh-CN）。
    await seedLocale(page);
    await stabilize(page);
    await test.step("选择分组维度", async () => {
      await page.goto("/reports/create");
      await page.getByLabel("Grouping 1").selectOption("campaignId");
      await page.getByRole("button", { name: "Create", exact: true }).click();
    });
    await test.step("报表出现数据", async () => {
      await expect(page.getByTestId("report-table")).toContainText("camp-demo-1");
    });
    await test.step("导出 CSV", async () => {
      const download = page.waitForEvent("download");
      await page.getByTestId("export").click();
      const file = await download;
      expect(file.suggestedFilename()).toMatch(/^report-campaignId.*\.csv$/);
    });
    expect(errors).toEqual([]);
  });

  test("任务 09 · 修改 Main Settings 并保存", async ({ page }) => {
    const errors = watchConsole(page);
    await mockParityApi(page);
    await stabilize(page);
    await test.step("打开 Main settings", async () => {
      await page.goto("/settings/main");
      await expect(page.getByRole("heading", { name: "Main settings", exact: true })).toBeVisible();
    });
    await test.step("修改落地页路径并保存", async () => {
      await page.locator("#settings-landing-path").fill("task-lander");
      await page.getByTestId("settings-save").click();
    });
    await test.step("显示已保存", async () => {
      await expect(page.getByText("Saved", { exact: true })).toBeVisible();
    });
    expect(errors).toEqual([]);
  });

  test("任务 10 · 从 Archive 恢复已删除对象", async ({ page }) => {
    const errors = watchConsole(page);
    await mockParityApi(page);
    // 覆盖 fixture 的静态 archive 桩：Offers 有 1 行，Restore 后移除。
    let offers = [row("offer-arch-1", { name: "Archived Offer", archived_at: NOW })];
    const counts = { offers: 1, campaigns: 0, flows: 0, landings: 0, sources: 0, networks: 0, domains: 0 };
    await page.route("**/api/admin/archive**", async (r) => {
      const url = new URL(r.request().url());
      const entity = url.searchParams.get("entity") ?? "campaigns";
      const method = r.request().method();
      if (method === "POST") {
        const id = decodeURIComponent(url.pathname.split("/").at(-2) ?? "");
        offers = offers.filter((x) => x.id !== id);
        counts.offers = offers.length;
        return r.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ ok: true, row: row(id) }),
        });
      }
      return r.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          entity,
          retentionDays: 60,
          purged: 0,
          counts,
          rows: entity === "offers" ? offers : [],
        }),
      });
    });
    await stabilize(page);
    await test.step("打开 Archive 的 Offers 页签", async () => {
      await page.goto("/maintenance/archive");
      await page.getByTestId("archive-tab-offers").click();
      await expect(page.getByTestId("archive-row-offer-arch-1")).toBeVisible();
    });
    await test.step("恢复该对象", async () => {
      await page.getByTestId("archive-restore-offer-arch-1").click();
      await expect(page.getByTestId("archive-row-offer-arch-1")).toHaveCount(0);
    });
    await test.step("空态提示出现", async () => {
      await expect(page.getByTestId("archive-empty")).toBeVisible();
    });
    expect(errors).toEqual([]);
  });
});
