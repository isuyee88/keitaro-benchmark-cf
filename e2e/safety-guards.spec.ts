import { expect, test, type Page, type Route } from "@playwright/test";

import { mockEditorApi } from "./entity-editor-helpers";

// #1546：连接器安全（loading 骨架 / 读取失败只读 + Retry / Clear 确认 / 保存失败保留草稿）与
// MAB 一键应用确认。所有接口 route-mock；失败路径断言取消零写请求。

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("i18nextLng", "en-US"));
});

const json = (route: Route, body: unknown, status = 200) => route.fulfill({ status, json: body });

const NETWORK_CONFIG = {
  kind: "generic_json",
  baseUrl: "https://api.network.example",
  offersUrl: "https://api.network.example/offers",
  syncMode: "manual",
  syncIntervalMinutes: 60,
  updatePolicy: "upsert",
};
const STORED_CREDENTIAL = {
  hasStoredCredential: true,
  hint: "••••9f2a",
  updatedAt: "2026-12-01T00:00:00.000Z",
};

const NETWORK_ROW = { id: "n1", name: "Network One", status: "active", postback_key_prefix: "n1_" };

test("#1546 网络连接器：加载中显示骨架且不可编辑；读取失败只读 + Retry 后可恢复", async ({ page }) => {
  await mockEditorApi(page, {
    networks: [{ id: "n1", name: "Network One", status: "active", postback_key_prefix: "n1_" }],
  });
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  let mode: "hang" | "fail" | "ok" = "hang";
  await page.route("**/api/admin/networks/n1/connector", async (route) => {
    if (mode === "hang") {
      await pending;
      mode = "ok";
      return json(route, { ok: true, connector: NETWORK_CONFIG, credential: STORED_CREDENTIAL });
    }
    if (mode === "fail") return json(route, { ok: false, error: "Connector store unavailable" }, 503);
    return json(route, { ok: true, connector: NETWORK_CONFIG, credential: STORED_CREDENTIAL });
  });
  try {
    await page.goto("/networks/n1");
    const panel = page.getByTestId("network-connector-panel");
    await expect(panel.getByTestId("network-connector-loading")).toBeVisible();
    // 加载中不得渲染可编辑空表单/保存按钮（防空值覆盖已存连接器）。
    await expect(panel.getByTestId("connector-save")).toHaveCount(0);
    await expect(panel.getByTestId("connector-offers-url")).toHaveCount(0);
    release();
    await expect(panel.getByTestId("connector-offers-url")).toHaveValue(NETWORK_CONFIG.offersUrl);
    await expect(panel.getByTestId("connector-save")).toBeEnabled();
  } finally {
    release();
  }

  // 读取失败：只读错误 + Retry，仍无可编辑空表单。
  mode = "fail";
  await page.goto("/networks/n1");
  const panel = page.getByTestId("network-connector-panel");
  await expect(panel.getByTestId("network-connector-failed")).toBeVisible();
  await expect(panel.getByTestId("network-connector-failed").getByRole("alert")).toContainText(
    "Connector store unavailable",
  );
  await expect(panel.getByTestId("network-connector-failed")).toContainText("nothing can be saved over it");
  await expect(panel.getByTestId("connector-save")).toHaveCount(0);
  await expect(panel.getByTestId("connector-offers-url")).toHaveCount(0);
  mode = "ok";
  await panel.getByTestId("network-connector-retry").click();
  await expect(panel.getByTestId("connector-offers-url")).toHaveValue(NETWORK_CONFIG.offersUrl);
  await expect(panel.getByTestId("connector-save")).toBeEnabled();
});

test("#1546 网络连接器：Clear credential 先确认取消零 PUT；保存失败保留草稿、成功清错误", async ({ page }) => {
  await mockEditorApi(page, { networks: [NETWORK_ROW] });
  let config = { ...NETWORK_CONFIG };
  let credential: { hasStoredCredential: boolean; hint: string; updatedAt: string | null } = { ...STORED_CREDENTIAL };
  let failSave = false;
  const puts: Array<Record<string, unknown>> = [];
  await page.route("**/api/admin/networks/n1/connector", async (route) => {
    if (route.request().method() === "PUT") {
      const body = route.request().postDataJSON() as Record<string, unknown>;
      puts.push(body);
      if (failSave) return json(route, { ok: false, error: "Connector save rejected" }, 503);
      config = { ...config, ...body };
      if (body.clearCredential) credential = { hasStoredCredential: false, hint: "", updatedAt: null };
      return json(route, { ok: true });
    }
    return json(route, { ok: true, connector: config, credential });
  });
  await page.goto("/networks/n1");
  const panel = page.getByTestId("network-connector-panel");
  // 凭据徽标位于 API Token label 内 → 按钮可访问名被 label 文本覆盖；按可见按钮文本定位。
  const clearButton = panel.locator("button").filter({ hasText: /^Clear$/ });
  await expect(clearButton).toBeVisible();

  // Clear 取消：零 PUT，凭据徽标仍在。
  await clearButton.click();
  const clearDialog = page.getByRole("dialog", { name: "Clear stored credential", exact: true });
  await expect(clearDialog).toBeVisible();
  await expect(clearDialog).toContainText("stop authenticating until a new token is saved");
  await clearDialog.getByTestId("confirm-cancel").click();
  await expect(clearDialog).toBeHidden();
  expect(puts).toEqual([]);
  await expect(clearButton).toBeVisible();

  // Clear 确认：一次 PUT 带 clearCredential:true，成功反馈 role=status，凭据徽标消失。
  await clearButton.click();
  await expect(clearDialog).toBeVisible();
  await clearDialog.getByTestId("confirm-accept").click();
  await expect.poll(() => puts.length).toBe(1);
  expect(puts[0]).toMatchObject({ clearCredential: true, offersUrl: NETWORK_CONFIG.offersUrl });
  await expect(panel.getByTestId("network-connector-notice")).toHaveAttribute("role", "status");
  await expect(clearButton).toHaveCount(0);

  // 保存失败：错误 role=alert，草稿保留，可重试。
  await panel.getByTestId("connector-offers-url").fill("https://api.network.example/offers-v2");
  failSave = true;
  await panel.getByTestId("connector-save").click();
  await expect.poll(() => puts.length).toBe(2);
  await expect(panel.getByTestId("network-connector-error")).toHaveAttribute("role", "alert");
  await expect(panel.getByTestId("network-connector-error")).toContainText("Connector save rejected");
  await expect(panel.getByTestId("connector-offers-url")).toHaveValue("https://api.network.example/offers-v2");

  // 重试成功：草稿提交成功、旧错误清除、成功反馈 role=status。
  failSave = false;
  await panel.getByTestId("connector-save").click();
  await expect.poll(() => puts.length).toBe(3);
  expect(puts[2]).toMatchObject({ offersUrl: "https://api.network.example/offers-v2" });
  await expect(panel.getByTestId("network-connector-notice")).toHaveAttribute("role", "status");
  await expect(panel.getByTestId("network-connector-error")).toHaveCount(0);
});

test("#1546 成本连接器：读取失败只读 + Retry；Clear credential 取消零 PUT、确认后更新", async ({ page }) => {
  await mockEditorApi(page, {
    sources: [{ id: "s1", name: "Source One", status: "active", type: "trillion", inbound_parameters: "" }],
  });
  let mode: "fail" | "ok" = "fail";
  let credential: { hasStoredCredential: boolean; hint: string; updatedAt: string | null } = { ...STORED_CREDENTIAL };
  const puts: Array<Record<string, unknown>> = [];
  const connector = {
    kind: "trillion",
    baseUrl: "https://trillion.com/api.html",
    secretRef: "TRILLION_API_KEY",
    syncMode: "manual",
    syncIntervalMinutes: 60,
    updatePolicy: "upsert",
  };
  await page.route("**/api/admin/sources/s1/cost-connector", async (route) => {
    if (route.request().method() === "PUT") {
      const body = route.request().postDataJSON() as Record<string, unknown>;
      puts.push(body);
      if (body.clearCredential) credential = { hasStoredCredential: false, hint: "", updatedAt: null };
      return json(route, { ok: true });
    }
    if (mode === "fail") return json(route, { ok: false, error: "Cost connector store unavailable" }, 503);
    return json(route, { ok: true, connector, credential });
  });
  await page.goto("/sources/s1");
  const panel = page.getByTestId("source-cost-connector-panel");
  await expect(panel.getByTestId("source-cost-connector-failed")).toBeVisible();
  await expect(panel.getByTestId("source-cost-connector-failed").getByRole("alert")).toContainText(
    "Cost connector store unavailable",
  );
  await expect(panel.getByTestId("source-connector-save")).toHaveCount(0);
  await expect(panel.getByTestId("source-connector-api-token")).toHaveCount(0);

  mode = "ok";
  await panel.getByTestId("source-cost-connector-retry").click();
  await expect(panel.getByTestId("source-connector-api-token")).toBeVisible();
  await expect(panel.getByTestId("source-connector-save")).toBeEnabled();

  await panel.getByRole("button", { name: "Clear", exact: true }).click();
  const clearDialog = page.getByRole("dialog", { name: "Clear stored credential", exact: true });
  await expect(clearDialog).toBeVisible();
  await expect(clearDialog).toContainText("Cost auto-sync will fail until a new credential is saved");
  await clearDialog.getByTestId("confirm-cancel").click();
  await expect(clearDialog).toBeHidden();
  expect(puts).toEqual([]);

  await panel.getByRole("button", { name: "Clear", exact: true }).click();
  await expect(clearDialog).toBeVisible();
  await clearDialog.getByTestId("confirm-accept").click();
  await expect.poll(() => puts.length).toBe(1);
  expect(puts[0]).toMatchObject({ clearCredential: true, kind: "trillion" });
  await expect(panel.getByTestId("source-cost-connector-notice")).toHaveAttribute("role", "status");
  await expect(panel.getByRole("button", { name: "Clear", exact: true })).toHaveCount(0);
});

test("#1546 MAB 一键应用：确认弹窗展示影响 Flow/Offer 数；取消零 POST、确认后一次 POST", async ({ page }) => {
  await mockEditorApi(page, {
    campaigns: [{ id: "1", name: "Campaign One", state: "active", default_offer_id: "", default_source_id: "" }],
    flows: [{ id: "f1", name: "Flow One", campaign_id: "1", state: "active" }],
  });
  let posts = 0;
  const preview = {
    ok: true,
    flows: 1,
    offers: 2,
    byFlow: [
      {
        flowId: "f1",
        flowName: "Flow One",
        offers: [
          {
            offerId: "o1",
            clicks: 100,
            revenue: 30,
            conversions: 3,
            currentWeight: 50,
            recommendedWeight: 90,
          },
          {
            offerId: "o2",
            clicks: 100,
            revenue: 5,
            conversions: 1,
            currentWeight: 50,
            recommendedWeight: 10,
          },
        ],
      },
    ],
  };
  await page.route("**/api/admin/campaigns/1/mab-weights", async (route) => {
    if (route.request().method() === "POST") {
      posts += 1;
      return json(route, { ok: true, flows: 1, offers: 2, applied: 2, byFlow: [] });
    }
    return json(route, preview);
  });
  // Campaign 编辑器的 Flow 进度面板会拉 /api/report/group；未桩时真实 401 会把页面踢回登录。
  await page.route("**/api/report/group**", (route) =>
    json(route, { ok: true, dims: ["flowId"], rows: [], has_more: false }),
  );
  await page.goto("/campaigns/1");
  await expect(page.getByTestId("campaign-editor")).toBeVisible();
  await page.getByTestId("campaign-mab-open").click();
  await page.getByTestId("campaign-mab-apply").click();

  // #1576：MAB 确认弹窗文案已本地化；本文件 beforeEach 固定 en-US，因此断言英文文案。
  const confirm = page.getByRole("dialog", { name: "Apply MAB recommended weights", exact: true });
  await expect(confirm).toBeVisible();
  await expect(confirm).toContainText("1 Flow(s)");
  await expect(confirm).toContainText("2 Offer(s)");
  await expect(confirm).toContainText("immediately rewrites live traffic allocation");
  // 取消：零 POST，推荐列表仍在。
  await confirm.getByTestId("confirm-cancel").click();
  await expect(confirm).toBeHidden();
  expect(posts).toBe(0);
  await expect(page.getByTestId("campaign-mab-apply")).toBeEnabled();

  // 确认：恰好一次 POST。
  await page.getByTestId("campaign-mab-apply").click();
  await expect(confirm).toBeVisible();
  await confirm.getByTestId("confirm-accept").click();
  await expect.poll(() => posts).toBe(1);
});
