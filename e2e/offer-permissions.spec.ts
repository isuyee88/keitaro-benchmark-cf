// offer-permissions.spec.ts —— #614 Offer 工作台按读写权限呈现（列表/操作层）：
// 四权限组可见性矩阵；只读浏览器写请求 0；直接 API 403 由服务端既有中间件裁决（本文件的 mock 读不到 403 路径）。
import { test, expect, type Page } from "@playwright/test";

import { E2E_TOKEN, mockBrandingApi, mockDashboardApi, mockEntityApi, mockSettingsApi } from "./helpers";
import { mockEditorApi } from "./entity-editor-helpers";

// 实体写请求 = 非 GET 且非 RUM 遥测（POST /api/rum 是浏览器性能上报，不是业务写）。
const isEntityWrite = (method: string, url: string) =>
  ["POST", "PUT", "PATCH", "DELETE"].includes(method) && new URL(url).pathname !== "/api/rum";

const offers = Array.from({ length: 3 }, (_, i) => ({
  id: String(i + 1),
  name: `Offer ${i + 1}`,
  state: "active",
  created_at: "2026-11-28T00:00:00Z",
  capacity: { status: "available", value: 10 },
}));

async function setup(page: Page, me: Record<string, unknown>, mode: "mantine" | "legacy" = "mantine") {
  await mockDashboardApi(page);
  await mockSettingsApi(page);
  await mockBrandingApi(page);
  await mockEntityApi(page);
  await page.addInitScript((mode) => {
    localStorage.setItem("offers.ui", mode);
    localStorage.setItem("i18nextLng", "en-US");
  }, mode);
  await page.route("**/api/admin/auth/me**", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, ...me }) }),
  );
  await page.route("**/api/admin/offers?**", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        total: offers.length,
        limit: 250,
        offset: 0,
        rows: offers.map((r) => ({ ...r })),
      }),
    }),
  );
  const writes: Array<{ method: string; url: string }> = [];
  page.on("request", (request) => {
    if (isEntityWrite(request.method(), request.url())) {
      writes.push({ method: request.method(), url: request.url() });
    }
  });
  return { writes };
}

const admin = { sub: "admin", role: "administrator", iat: 1, exp: 9999999999 };
const readOnly = { sub: "ro", role: "member", permissions: { offers: ["read"] }, iat: 1, exp: 9999999999 };
const writeOnly = { sub: "wo", role: "member", permissions: { offers: ["write"] }, iat: 1, exp: 9999999999 };
const none = { sub: "none", role: "member", permissions: {}, iat: 1, exp: 9999999999 };

for (const [label, me] of [
  ["administrator", admin],
  ["offers:write", writeOnly],
] as const) {
  test(`#614 ${label}: create and duplicate entry points are visible`, async ({ page }) => {
    const { writes } = await setup(page, me);
    await page.goto("/offers");
    await expect(page.getByTestId("entity-table")).toContainText("Offer 1");
    await expect(page.getByTestId("object-create")).toBeVisible();
    await expect(page.getByTestId("row-duplicate-1")).toBeVisible();
    expect(writes.length).toBe(0); // 仅导航，不触发写
  });
}

test("#614 offers:read: list stays readable; write entry points are absent; zero write requests", async ({ page }) => {
  const { writes } = await setup(page, readOnly);
  await page.goto("/offers");
  await expect(page.getByTestId("entity-table")).toContainText("Offer 1");
  await expect(page.getByTestId("object-create")).toHaveCount(0);
  await expect(page.getByTestId("row-duplicate-1")).toHaveCount(0);
  expect(writes.length).toBe(0);
});

test("#614-C21 no offer permission: list renders no rows (identity-gated), zero write requests", async ({ page }) => {
  const { writes } = await setup(page, none);
  await page.goto("/offers");
  const table = page.getByTestId("entity-table");
  await expect(table).not.toContainText("Offer 1"); // 前一账号的快照/缓存不得显示给无权会话
  await expect(table).toBeVisible();
  await expect(page.getByTestId("object-create")).toHaveCount(0);
  expect(writes.length).toBe(0);
});

test("#614 offers:read replaces nothing and has no bulk write controls", async ({ page }) => {
  const { writes } = await setup(page, readOnly);
  await page.goto("/offers");
  await expect(page.getByTestId("entity-table")).toContainText("Offer 1");
  await expect(page.getByTestId("offers-bulk-replace-domain-input")).toHaveCount(0);
  await expect(page.getByTestId("offers-bulk-assign-group")).toHaveCount(0);
  expect(writes.length).toBe(0);
});

test("#614 legacy mode: read member browses Offers but sees no create/copy entry", async ({ page }) => {
  const { writes } = await setup(page, readOnly, "legacy");
  await page.goto("/offers");
  await expect(page.getByTestId("object-list-offers")).toBeVisible();
  await expect(page.getByTestId("object-list-offers")).toContainText("Offer 1");
  await expect(page.getByTestId("object-create")).toHaveCount(0);
  await expect(page.getByTestId("row-duplicate-1")).toHaveCount(0);
  expect(writes.length).toBe(0);
});

test("#614 same-document identity switch: old writer permission is not reused by the reader", async ({ page }) => {
  const { writes } = await setup(page, admin);
  const meRequests: string[] = [];
  // 按当前 bearer 返回不同身份：writer=e2e-token(admin)，reader=reader-token(offers:read)。
  await page.route("**/api/admin/auth/me**", (route) => {
    const bearer = route.request().headers()["authorization"] ?? "";
    meRequests.push(bearer);
    const me = bearer.includes("reader-token") ? readOnly : admin;
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, ...me }) });
  });
  await page.goto("/offers");
  await expect(page.getByTestId("entity-table")).toContainText("Offer 1");
  await expect(page.getByTestId("object-create")).toBeVisible();
  expect(meRequests.length).toBeGreaterThanOrEqual(1);

  // 同文档换身份：不刷新文档、不重置 QueryClient，只替换 bearer 并做 SPA 重新进入。
  await page.evaluate(() => localStorage.setItem("admin.token", "reader-token"));
  await page.getByRole("link", { name: "Dashboard", exact: true }).click({ timeout: 5000 });
  await expect.poll(() => new URL(page.url()).pathname).toBe("/");
  await page.evaluate(() => {
    const state = { ...history.state, idx: (history.state?.idx ?? 0) + 1, key: "identity-switch" };
    history.pushState(state, "", "/offers");
    dispatchEvent(new PopStateEvent("popstate", { state }));
  });
  await expect.poll(() => new URL(page.url()).pathname).toBe("/offers");
  await expect(page.getByTestId("entity-table")).toContainText("Offer 1");
  // 新身份必须有新的 /auth/me 请求（不能沿用旧账号的 60s 缓存），且写入口隐藏。
  await expect.poll(() => meRequests.filter((bearer) => bearer.includes("reader-token")).length).toBe(1);
  expect(meRequests[meRequests.length - 1]).toContain("reader-token");
  await expect(page.getByTestId("object-create")).toHaveCount(0);
  await expect(page.getByTestId("row-duplicate-1")).toHaveCount(0);
  expect(writes.length).toBe(0);
});

// —— #614-C20：Offer 直达编辑器权限闭环（direct /offers/new 与 /offers/<id>）——
async function editorSetup(page: Page, me: Record<string, unknown>) {
  await page.addInitScript(() => localStorage.setItem("i18nextLng", "en-US"));
  const api = await mockEditorApi(page, {
    offers: [{ id: "1", name: "Offer 1", state: "active", url: "https://o.test", network_id: "1" }],
  });
  await page.route("**/api/admin/auth/me**", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, ...me }) }),
  );
  const writes: Array<{ method: string; url: string }> = [];
  page.on("request", (request) => {
    if (isEntityWrite(request.method(), request.url())) {
      writes.push({ method: request.method(), url: request.url() });
    }
  });
  return { api, writes };
}
const saveButton = (page: Page) => page.locator('button[type="submit"]').first();
const deleteButton = (page: Page) => page.getByRole("button", { name: "Delete", exact: true });
const offerForm = (page: Page) => page.getByTestId("entity-form");
const offerName = (page: Page) => offerForm(page).getByRole("textbox", { name: "Offer name", exact: true });

function submitOfferForm(page: Page, token?: string) {
  return offerForm(page).evaluate((form: HTMLFormElement, token) => {
    if (token) localStorage.setItem("admin.token", token);
    let submitted = false;
    form.addEventListener(
      "submit",
      () => {
        submitted = true;
      },
      { once: true },
    );
    form.requestSubmit();
    return submitted;
  }, token);
}

test("#614-C20 admin: editor Save persists a PUT and navigates back to the list", async ({ page }) => {
  const { api, writes } = await editorSetup(page, admin);
  await page.goto("/offers/1");
  await expect(saveButton(page)).toBeEnabled();
  await saveButton(page).click();
  await expect.poll(() => api.saveRequests.length).toBe(1);
  expect(api.saveRequests[0]).toMatchObject({ method: "PUT", name: "offers" });
  await expect.poll(() => new URL(page.url()).pathname).toBe("/offers");
  expect(writes.length).toBe(1);
});

test("#614-C21 offers:read: fields and actions disabled, native submit sends zero writes", async ({ page }) => {
  const { api, writes } = await editorSetup(page, readOnly);
  await page.goto("/offers/1");
  await expect(offerName(page)).toHaveValue("Offer 1");
  await expect(offerName(page)).toBeDisabled();
  await expect(saveButton(page)).toBeDisabled();
  await expect(deleteButton(page)).toBeDisabled();
  expect(await submitOfferForm(page)).toBe(true);
  await page.keyboard.press("Control+s");
  await page.keyboard.press("Meta+s");
  await expect(offerName(page)).toHaveValue("Offer 1");
  expect(api.saveRequests).toHaveLength(0);
  expect(writes.length).toBe(0);
});

test("#614-C21 no offer permission: direct /offers/1 renders no form (identity-gated), zero writes", async ({
  page,
}) => {
  const { writes } = await editorSetup(page, none);
  await page.goto("/offers/1");
  await expect(page.getByTestId("offers-read-denied")).toBeVisible();
  expect(await page.getByTestId("offers-read-denied").textContent()).toContain("not readable");
  await expect(saveButton(page)).toHaveCount(0);
  expect(writes.length).toBe(0);
});

test("#614-C21 offers:read: direct /offers/new is read-only", async ({ page }) => {
  const { writes } = await editorSetup(page, readOnly);
  await page.goto("/offers/new");
  await expect(saveButton(page)).toBeDisabled();
  expect(writes.length).toBe(0);
});

test("#614-C21 no offer permission: direct /offers/new is denied", async ({ page }) => {
  const { writes } = await editorSetup(page, none);
  await page.goto("/offers/new");
  await expect(page.getByTestId("offers-read-denied")).toBeVisible();
  await expect(saveButton(page)).toHaveCount(0);
  expect(writes.length).toBe(0);
});

test("#614-C20 offers:read can view the object and exit; zero writes", async ({ page }) => {
  const { writes } = await editorSetup(page, readOnly);
  await page.goto("/offers/1");
  await expect(offerName(page)).toHaveValue("Offer 1");
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect.poll(() => new URL(page.url()).pathname).toBe("/offers");
  expect(writes.length).toBe(0);
});

test("#614-C20 late identity receipt: reader /me resolved after mount keeps writer entries blocked", async ({
  page,
}) => {
  const { writes } = await editorSetup(page, admin);
  let releaseMe!: () => void;
  const heldMe = new Promise<void>((resolve) => {
    releaseMe = resolve;
  });
  await page.route("**/api/admin/auth/me**", async (route) => {
    await heldMe;
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, ...readOnly }),
    });
  });
  await page.goto("/offers/1");
  await expect(page.getByTestId("offers-read-denied")).toBeVisible(); // me 未回执：fail-closed，不显示旧数据
  releaseMe();
  await expect(saveButton(page)).toBeDisabled(); // 只读身份回执后仍无写入口
  await expect(deleteButton(page)).toBeDisabled();
  expect(writes.length).toBe(0);
});

test("#614-C20 offers:write member keeps the editor writable", async ({ page }) => {
  const { api, writes } = await editorSetup(page, writeOnly);
  await page.goto("/offers/1");
  await expect(saveButton(page)).toBeEnabled();
  await saveButton(page).click();
  await expect.poll(() => api.saveRequests.length).toBe(1);
  expect(writes.length).toBe(1);
});

const otherToken = "offer-other-account";
const deniedToken = "offer-denied-account";
const firstAccountName = "First account Offer";
const otherAccountName = "Second account Offer";

function holdResponse() {
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { release, pending };
}

function switchInDocument(page: Page, token: string, path: string) {
  return page.evaluate(
    ({ token, path }) => {
      localStorage.setItem("admin.token", token);
      const state = { ...history.state, idx: (history.state?.idx ?? 0) + 1, key: "offer-account-switch" };
      history.pushState(state, "", path);
      dispatchEvent(new PopStateEvent("popstate", { state }));
    },
    { token, path },
  );
}

async function mockOfferAccountSwitch(page: Page, scope: "list" | "detail", heldToken?: string) {
  const hold = holdResponse();
  const reads: string[] = [];
  const identities: string[] = [];
  let heldResponseFinished = false;
  const tokenOf = (authorization: string | undefined) => authorization?.replace(/^Bearer /i, "") ?? "";
  await page.route("**/api/admin/auth/me**", async (route) => {
    const token = tokenOf(route.request().headers()["authorization"]);
    identities.push(token);
    const me = token === otherToken ? readOnly : token === deniedToken ? none : admin;
    await route.fulfill({ json: { ok: true, ...me } });
  });
  await page.route(scope === "list" ? "**/api/admin/offers?**" : "**/api/admin/offers/1", async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const token = tokenOf(route.request().headers()["authorization"]);
    reads.push(token);
    if (token === heldToken) await hold.pending;
    const row = {
      ...offers[0],
      name: token === otherToken ? otherAccountName : firstAccountName,
      url: "https://o.test",
      conversion_cap_enabled: scope === "detail" ? 1 : 0,
    };
    const json = scope === "list" ? { ok: true, rows: [row], total: 1, limit: 250, offset: 0 } : { ok: true, row };
    try {
      await route.fulfill(token === deniedToken ? { status: 403, json: { ok: false } } : { json });
    } catch (error) {
      // A cancelled held request cannot reach the browser after the session changes.
      if (token !== heldToken) throw error;
    } finally {
      if (token === heldToken) heldResponseFinished = true;
    }
  });
  return { hold, reads, identities, heldResponseFinished: () => heldResponseFinished };
}

for (const mode of ["mantine", "legacy"] as const) {
  const offerLink = (page: Page, name: string) => page.getByRole("link", { name, exact: true });

  test(`#614 ${mode}: selection belongs to the account that selected it`, async ({ page }) => {
    await setup(page, admin, mode);
    await mockOfferAccountSwitch(page, "list");
    await page.goto("/offers");
    const selection = (name: string) => page.getByRole("row").filter({ hasText: name }).getByRole("checkbox").first();
    await expect(offerLink(page, firstAccountName)).toBeVisible();
    await selection(firstAccountName).check();
    await switchInDocument(page, otherToken, "/offers?identity=reader");
    await expect(offerLink(page, otherAccountName)).toBeVisible();
    await expect(selection(otherAccountName)).not.toBeChecked();
  });

  for (const action of ["export", "duplicate"] as const) {
    test(`#614 ${mode}: same-task credential change blocks row ${action}`, async ({ page }) => {
      const { writes } = await setup(page, admin, mode);
      await mockOfferAccountSwitch(page, "list");
      const downloads: string[] = [];
      page.on("download", (file) => downloads.push(file.suggestedFilename()));
      await page.goto("/offers");
      await expect(offerLink(page, firstAccountName)).toBeVisible();
      const control = page.getByTestId(`row-${action}-1`);
      await expect(control).toBeEnabled();
      const unexpectedWrite = page
        .waitForRequest((request) => isEntityWrite(request.method(), request.url()), { timeout: 600 })
        .then(
          () => true,
          () => false,
        );
      await control.evaluate((node: HTMLElement, token) => {
        localStorage.setItem("admin.token", token);
        node.click();
      }, otherToken);
      expect(await unexpectedWrite).toBe(false);
      expect(downloads).toHaveLength(0);
      expect(writes).toHaveLength(0);
    });
  }

  test(`#614 ${mode}: old paged export stops before reading another account's next page`, async ({ page }) => {
    await setup(page, admin, mode);
    await mockOfferAccountSwitch(page, "list");
    const downloads: string[] = [];
    page.on("download", (file) => downloads.push(file.suggestedFilename()));
    await page.goto("/offers");
    await expect(offerLink(page, firstAccountName)).toBeVisible();
    const hold = holdResponse();
    let firstPageStarted = false;
    let firstPageFinished = false;
    await page.route("**/api/admin/offers?**", async (route) => {
      const request = route.request();
      if (request.headers().authorization !== `Bearer ${E2E_TOKEN}`) return route.fallback();
      firstPageStarted = true;
      await hold.pending;
      await route.fulfill({
        json: {
          ok: true,
          total: 251,
          rows: Array.from({ length: 250 }, (_, i) => ({ ...offers[0], id: String(i + 1) })),
        },
      });
      firstPageFinished = true;
    });
    let nextPage: Promise<boolean>;
    try {
      await page.getByTestId(mode === "mantine" ? "offers-export" : "export").click();
      await expect.poll(() => firstPageStarted).toBe(true);
      await switchInDocument(page, otherToken, "/offers?identity=reader");
      await expect(offerLink(page, otherAccountName)).toBeVisible();
      nextPage = page
        .waitForRequest((request) => new URL(request.url()).searchParams.get("offset") === "250", { timeout: 600 })
        .then(
          () => true,
          () => false,
        );
    } finally {
      hold.release();
    }
    await expect.poll(() => firstPageFinished).toBe(true);
    expect(await nextPage!).toBe(false);
    expect(downloads).toHaveLength(0);
  });

  test(`#614 ${mode}: readable account switch does not reuse the previous rows while loading`, async ({ page }) => {
    await setup(page, admin, mode);
    const { hold, reads } = await mockOfferAccountSwitch(page, "list", otherToken);
    await page.goto("/offers");
    await expect(offerLink(page, firstAccountName)).toBeVisible();
    try {
      await switchInDocument(page, otherToken, "/offers?identity=reader");
      await expect.poll(() => reads).toContain(otherToken);
      await expect(offerLink(page, firstAccountName)).toHaveCount(0);
      await expect(offerLink(page, otherAccountName)).toHaveCount(0);
    } finally {
      hold.release();
    }
    await expect(offerLink(page, otherAccountName)).toBeVisible();
    await expect(offerLink(page, firstAccountName)).toHaveCount(0);
    await expect(page.getByTestId("object-create")).toHaveCount(0);
  });

  test(`#614 ${mode}: switch to an account with no read permission clears the fresh cached rows`, async ({ page }) => {
    const { writes } = await setup(page, admin, mode);
    const { identities, reads } = await mockOfferAccountSwitch(page, "list");
    await page.goto("/offers");
    await expect(offerLink(page, firstAccountName)).toBeVisible();
    await switchInDocument(page, deniedToken, "/offers?identity=denied");
    await expect.poll(() => identities).toContain(deniedToken);
    await expect(offerLink(page, firstAccountName)).toHaveCount(0);
    await expect(page.getByTestId("object-create")).toHaveCount(0);
    expect(reads).not.toContain(deniedToken);
    expect(writes).toHaveLength(0);
  });

  test(`#614 ${mode}: the previous list response cannot overwrite the current account`, async ({ page }) => {
    await setup(page, admin, mode);
    const firstToken = E2E_TOKEN;
    const { hold, reads, heldResponseFinished } = await mockOfferAccountSwitch(page, "list", firstToken);
    await page.goto("/offers");
    try {
      await expect.poll(() => reads).toContain(firstToken);
      await switchInDocument(page, otherToken, "/offers?identity=reader");
      await expect(offerLink(page, otherAccountName)).toBeVisible();
    } finally {
      hold.release();
    }
    await expect.poll(heldResponseFinished).toBe(true);
    await expect(offerLink(page, otherAccountName)).toBeVisible();
    await expect(offerLink(page, firstAccountName)).toHaveCount(0);
  });
}

test("#614 stale detail Retry cannot send a request using newly switched credentials", async ({ page }) => {
  await editorSetup(page, admin);
  await mockOfferAccountSwitch(page, "detail");
  const me = holdResponse();
  await page.route("**/api/admin/auth/me**", async (route) => {
    if (route.request().headers().authorization !== `Bearer ${otherToken}`) return route.fallback();
    await me.pending;
    await route.fulfill({ json: { ok: true, ...readOnly } });
  });
  await page.route("**/api/admin/offers/1", (route) =>
    route.fulfill({ status: 502, json: { ok: false, error: "unavailable" } }),
  );
  await page.goto("/offers/1");
  const retry = page.getByRole("button", { name: "Retry", exact: true });
  await expect(retry).toBeVisible();
  const unexpectedRead = page
    .waitForRequest((request) => new URL(request.url()).pathname === "/api/admin/offers/1", { timeout: 600 })
    .then(
      () => true,
      () => false,
    );
  try {
    await retry.evaluate((node: HTMLElement, token) => {
      localStorage.setItem("admin.token", token);
      node.click();
    }, otherToken);
    expect(await unexpectedRead).toBe(false);
  } finally {
    me.release();
  }
});

test("#614 previous account's delayed save cannot close the current account's editor", async ({ page }) => {
  await editorSetup(page, admin);
  await mockOfferAccountSwitch(page, "detail");
  const hold = holdResponse();
  let started = false;
  await page.route("**/api/admin/offers/1", async (route) => {
    if (route.request().method() !== "PUT") return route.fallback();
    started = true;
    await hold.pending;
    await route.fulfill({ json: { ok: true, row: { ...offers[0], name: "Saved first account" } } });
  });
  await page.goto("/offers/1");
  await expect(offerName(page)).toHaveValue(firstAccountName);
  await offerName(page).fill("Saved first account");
  const saveResponse = page.waitForResponse(
    (response) => response.request().method() === "PUT" && new URL(response.url()).pathname === "/api/admin/offers/1",
  );
  try {
    await saveButton(page).click();
    await expect.poll(() => started).toBe(true);
    await switchInDocument(page, otherToken, "/offers/1?identity=reader");
    await expect(offerName(page)).toHaveValue(otherAccountName);
  } finally {
    hold.release();
  }
  await (await saveResponse).finished();
  await page.evaluate(
    () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
  );
  await expect.poll(() => new URL(page.url()).pathname).toBe("/offers/1");
  await expect(offerName(page)).toHaveValue(otherAccountName);
});

test("#614 same-document account switch loads the new Offer instead of the previous draft", async ({ page }) => {
  const { writes } = await editorSetup(page, admin);
  const { hold, reads } = await mockOfferAccountSwitch(page, "detail", otherToken);
  await page.goto("/offers/1");
  await expect(offerName(page)).toHaveValue(firstAccountName);
  await offerName(page).fill("First account unsaved draft");
  try {
    await switchInDocument(page, otherToken, "/offers/1?identity=reader");
    await expect.poll(() => reads).toContain(otherToken);
    await expect(offerName(page)).toHaveCount(0);
  } finally {
    hold.release();
  }
  await expect(offerName(page)).toHaveValue(otherAccountName);
  await expect(offerName(page)).toBeDisabled();
  expect(writes).toHaveLength(0);
});

test("#614 credentials changed in the same task as native submit never send the previous draft", async ({ page }) => {
  const { api, writes } = await editorSetup(page, admin);
  await mockOfferAccountSwitch(page, "detail");
  await page.goto("/offers/1");
  await expect(saveButton(page)).toBeEnabled();
  await offerName(page).fill("First account unsaved draft");
  const saveRequest = page
    .waitForRequest(
      (request) => request.method() === "PUT" && new URL(request.url()).pathname === "/api/admin/offers/1",
      { timeout: 750 },
    )
    .then(
      () => true,
      () => false,
    );
  expect(await submitOfferForm(page, otherToken)).toBe(true);
  expect(await saveRequest).toBe(false);
  expect(api.saveRequests).toHaveLength(0);
  expect(writes).toHaveLength(0);
});

test("#614 Mantine CSV export is disabled while account permission is pending and after denial", async ({ page }) => {
  await setup(page, none);
  const { reads } = await mockOfferAccountSwitch(page, "list");
  const me = holdResponse();
  let meRequested = false;
  await page.route("**/api/admin/auth/me**", async (route) => {
    meRequested = true;
    await me.pending;
    await route.fulfill({ json: { ok: true, ...none } });
  });
  const exportButton = page.getByTestId("offers-export");
  const deniedIdentity = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/admin/auth/me");
  await page.goto("/offers");
  try {
    await expect.poll(() => meRequested).toBe(true);
    await expect(exportButton).toBeDisabled();
    expect(reads).toHaveLength(0);
  } finally {
    me.release();
  }
  await (await deniedIdentity).finished();
  await expect(exportButton).toBeDisabled();
  expect(reads).toHaveLength(0);
});

test("#614 a previous capacity response cannot overwrite the current Offer capacity", async ({ page }) => {
  await editorSetup(page, admin);
  await mockOfferAccountSwitch(page, "detail");
  const hold = holdResponse();
  const reads: string[] = [];
  let firstResponseFinished = false;
  await page.route("**/api/admin/offers/1/capacity", async (route) => {
    const { authorization } = route.request().headers();
    const token = authorization?.replace(/^Bearer /i, "") ?? "";
    const firstAccount = token === E2E_TOKEN;
    reads.push(token);
    if (firstAccount) await hold.pending;
    try {
      await route.fulfill({
        json: {
          ok: true,
          capacity: {
            enabled: true,
            exhausted: false,
            day: { used: firstAccount ? 1 : 8, limit: 10, remaining: firstAccount ? 9 : 2 },
            total: { used: 0, limit: null, remaining: null },
          },
        },
      });
    } catch (error) {
      if (!firstAccount) throw error;
    } finally {
      if (firstAccount) firstResponseFinished = true;
    }
  });
  await page.goto("/offers/1");
  const capacity = page.getByRole("status", { name: "Offer capacity" });
  try {
    await expect(offerName(page)).toHaveValue(firstAccountName);
    await expect.poll(() => reads).toContain(E2E_TOKEN);
    await switchInDocument(page, otherToken, "/offers/1?identity=reader");
    await expect(offerName(page)).toHaveValue(otherAccountName);
    await expect(capacity).toContainText("Day 2 / 10 left");
  } finally {
    hold.release();
  }
  await expect.poll(() => firstResponseFinished).toBe(true);
  await expect(capacity).toContainText("Day 2 / 10 left");
  await expect(capacity).not.toContainText("Day 9 / 10 left");
  expect(reads).toContain(otherToken);
});
