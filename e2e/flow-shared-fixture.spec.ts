import { test, expect } from "@playwright/test";
import { randomUUID } from "node:crypto";

// Explicit local exercise only. This is not a remote stage certificate.
test.skip(process.env.FLOW_LOCAL_FIXTURE !== "1", "requires an isolated local fixture server");
test.use({ storageState: { cookies: [], origins: [] }, locale: "en-US" });

test("shared Flow local application: attach, route edits, reopen, clone, delivery and detach", async ({
  page,
  request,
  baseURL,
}) => {
  test.setTimeout(180_000);
  page.setDefaultTimeout(20_000);
  const base = new URL(baseURL!);
  expect(base.protocol).toBe("http:");
  expect(["localhost", "127.0.0.1"]).toContain(base.hostname);
  const identity = await (await request.get("/__fixture/identity")).json();
  expect(identity).toMatchObject({ environment: "local-fixture", remoteBindings: false, outbound: "blocked" });
  const login = await request.post("/api/admin/auth/login", {
    data: { username: "fixture-admin", password: "fixture-only-password" },
  });
  expect(login.status()).toBe(200);
  const { token } = await login.json();
  const api = async (path: string, method = "GET", data?: unknown, status = 200) => {
    const response = await request.fetch(`/api/admin/${path}`, {
      method,
      headers: { authorization: `Bearer ${token}` },
      ...(data ? { data } : {}),
    });
    expect(response.status(), `${method} ${path}`).toBe(status);
    return response.json();
  };
  const create = async (entity: string, data: unknown) => (await api(entity, "POST", data, 201)).row;
  const suffix = randomUUID().slice(0, 8);
  const offer = await create("offers", {
    name: `B2b offer ${suffix}`,
    url: `${base.origin}/__fixture/offer?subid={subid}`,
  });
  const a = await create("campaigns", { name: `B2b A ${suffix}`, state: "inactive" });
  const b = await create("campaigns", { name: `B2b B ${suffix}`, state: "inactive" });
  const flow = await create("flows", {
    name: `B2b shared ${suffix}`,
    campaign_id: a.id,
    offer_id: offer.id,
    state: "active",
  });
  const spare = await create("flows", { name: `B2b spare ${suffix}`, offer_id: offer.id, state: "active" });
  await page.route("**/*", (route) =>
    new URL(route.request().url()).origin === base.origin ? route.continue() : route.abort(),
  );
  await page.addInitScript(() => localStorage.setItem("i18nextLng", "en"));
  page.on("dialog", (dialog) => void dialog.accept());
  await page.goto(`/login?next=/campaigns/${b.id}`);
  await page.locator('input[autocomplete="username"]').fill("fixture-admin");
  await page.locator('input[autocomplete="current-password"]').fill("fixture-only-password");
  await page.locator('button[type="submit"]').click();
  await expect(page).toHaveURL(`${base.origin}/campaigns/${b.id}`);
  const attach = async (candidate: { id: string; name: string }) => {
    await page.getByRole("button", { name: "Attach Flow", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Attach Flow", exact: true });
    await dialog.getByLabel("Search Flows").fill(candidate.name);
    await dialog.getByRole("button", { name: "Search", exact: true }).click();
    await dialog.getByTestId(`flow-attach-select-${candidate.id}`).check();
    await dialog.getByTestId("flow-attach-submit").click();
    await expect(dialog.getByTestId("flow-attach-result")).toContainText("Attached 1 Flow");
    await dialog.getByRole("button", { name: "Done", exact: true }).click();
    await expect(page.getByTestId(`campaign-flow-row-${candidate.id}`)).toBeVisible();
  };
  await attach(flow);
  for (const campaign of [a, b]) await api(`campaigns/${campaign.id}`, "PUT", { name: campaign.name, state: "active" });
  await page.reload();
  const input = (field: string) => page.getByTestId(`campaign-flow-${field}-${flow.id}`);
  for (const [field, value] of [
    ["weight", "42"],
    ["position", "7"],
  ]) {
    const changed = page.waitForResponse(
      (r) => r.url().endsWith(`/flows/${flow.id}/attach/${b.id}`) && r.request().method() === "PATCH",
    );
    await input(field).fill(value);
    await input(field).blur();
    expect((await changed).status()).toBe(200);
    await expect(input(field)).toHaveValue(value);
  }
  await page.reload();
  await expect(input("weight")).toHaveValue("42");
  await expect(input("position")).toHaveValue("7");
  const bRows = (await api(`flows?campaign_id=${b.id}`)).rows;
  expect(bRows.find((row: { id: string }) => row.id === flow.id)).toMatchObject({
    weight: 42,
    position: 7,
    campaign_ids: [a.id, b.id],
  });
  expect((await api(`flows?campaign_id=${a.id}`)).rows[0]).toMatchObject({ weight: 100, position: 0 });

  await input("active").click();
  await expect(page.getByTestId("flow-action-error")).toContainText("retain an executable route");
  await expect(input("active")).toBeChecked();
  await input("detach").click();
  await expect(page.getByTestId("flow-action-error")).toContainText("retain an executable route");
  await expect(page.getByTestId(`campaign-flow-row-${flow.id}`)).toBeVisible();

  await input("edit").click();
  const editor = page.getByRole("dialog", { name: `Flow #${flow.id}`, exact: true });
  const renamed = `B2b saved ${suffix}`;
  await editor.getByLabel("Flow name", { exact: true }).fill(renamed);
  await editor.getByRole("button", { name: "Save", exact: true }).click();
  await expect(editor).toBeHidden();
  await input("edit").click();
  await expect(editor.getByLabel("Flow name", { exact: true })).toHaveValue(renamed);
  await editor.getByRole("button", { name: "关闭", exact: true }).click();
  expect((await api(`flows/${flow.id}`)).row.name).toBe(renamed);
  const cloned = page.waitForResponse((r) => r.url().endsWith("/api/admin/flows") && r.request().method() === "POST");
  await input("clone").click();
  const cloneResponse = await cloned;
  expect(cloneResponse.status()).toBe(201);
  const clone = (await cloneResponse.json()).row;
  expect((await api(`flows/${clone.id}`)).row).toMatchObject({ campaign_ids: [b.id], state: "inactive" });

  const click = await request.get(`/c/${b.id}`, { maxRedirects: 0, headers: { "user-agent": "Mozilla/5.0 B2bLocal" } });
  expect(click.status()).toBe(302);
  const destination = new URL(click.headers().location);
  expect(destination.origin).toBe(base.origin);
  expect(destination.pathname).toBe("/__fixture/offer");
  expect(destination.searchParams.get("subid")).toBeTruthy();
  const conversionId = `b2b-local-${suffix}`;
  const postback = await request.post("/api/postback", {
    headers: { "x-postback-key": "local-fixture-postback-only" },
    data: { clickId: destination.searchParams.get("subid"), conversionId, revenue: 3.5, status: "sale" },
  });
  expect(postback.status()).toBe(200);
  expect(await postback.json()).toMatchObject({ ok: true, meta: { campaignId: b.id, conversionId, inserted: true } });
  const conversions = await api(`conversions?campaign_id=${b.id}&conversion_id=${conversionId}`);
  expect(conversions.rows).toEqual(
    expect.arrayContaining([expect.objectContaining({ campaignId: b.id, flowId: flow.id })]),
  );

  await attach(spare);
  await input("active").click();
  await expect(input("active")).not.toBeChecked();
  await page.reload();
  await expect(input("active")).not.toBeChecked();
  await input("active").click();
  await expect(input("active")).toBeChecked();
  await input("detach").click();
  await expect(page.getByTestId(`campaign-flow-row-${flow.id}`)).toHaveCount(0);
  expect((await api(`flows/${flow.id}`)).row.campaign_ids).toEqual([a.id]);
  await api(`flows/${flow.id}`, "DELETE", undefined, 409);
  await page.reload();
  await expect(page.getByTestId(`campaign-flow-row-${flow.id}`)).toHaveCount(0);
  await expect(page.getByTestId(`campaign-flow-row-${spare.id}`)).toBeVisible();
});
