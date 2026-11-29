// #539 对象列表分页剩余范围：跳页 / 总页数 / 页码交互（Legacy）/ 旧 0-based URL 兼容 /
// 越界纠偏 / 超预算 URL / 数据缩减→回升后第三页可达 / 键盘 / 窄屏换行。
// Mantine 与 Legacy 双模式同断言；桩按服务端契约实现 limit/offset/total（offset 越界返回空行）。
import { test, expect, type Page } from "@playwright/test";

import { mockBrandingApi, mockDashboardApi, mockEntityApi, mockSettingsApi } from "./helpers";

type Row = { id: string; name: string; state?: string; created_at?: string };

const rows51 = Array.from({ length: 51 }, (_, i) => ({
  id: `c-${i + 1}`,
  name: `Campaign ${String(i + 1).padStart(2, "0")}`,
  state: "active",
  created_at: "2026-11-28T00:00:00Z",
}));

async function prepare(page: Page, mode: "mantine" | "legacy", seed: Row[]) {
  await mockDashboardApi(page);
  await mockSettingsApi(page);
  await mockBrandingApi(page);
  await mockEntityApi(page);
  // #539：语言按模式固定，保证共享断言在两种模式下都成立——
  // mantine 范围文本走 L("of")（需 en-US "of"）；legacy 刷新钮 aria-label 走 L("刷新")（需 zh-CN "刷新"）。
  await page.addInitScript(
    (value) => {
      localStorage.setItem("campaigns.ui", value.mode);
      localStorage.setItem("i18nextLng", value.lang);
    },
    { mode, lang: mode === "mantine" ? "en-US" : "zh-CN" },
  );
  const store: Row[] = [...seed];
  const requests: URL[] = [];
  await page.route("**/api/admin/campaigns?**", async (route) => {
    const url = new URL(route.request().url());
    requests.push(url);
    const limit = Number(url.searchParams.get("limit") ?? 25);
    const offset = Number(url.searchParams.get("offset") ?? 0);
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        limit,
        offset,
        total: store.length,
        rows: store.slice(offset, offset + limit).map((r) => ({ ...r })),
      }),
    });
  });
  return {
    requests,
    setStore: (rows: Row[]) => {
      store.splice(0, store.length, ...rows);
    },
  };
}

const jumpInput = (page: Page) => page.getByTestId("page-jump-input");

// #539：分页容器按模式取真实 testid——Mantine 根容器是 `${name}-pagination`（campaigns-pagination），
// Legacy 根容器是 pagination；不改父容器 testid（其他测试依赖），由 spec 按 mode 定位。
const pager = (page: Page, mode: "mantine" | "legacy") =>
  page.getByTestId(mode === "mantine" ? "campaigns-pagination" : "pagination");

// #539 C02：SPA 重入辅助——同一 SPA 文档内可变 total 桩（不从 route 外清缓存）。
// 语言两模式统一 en-US：Dashboard 导航链接与 “of” 文案稳定（本组用例不使用 legacy 刷新钮）。
async function prepareSpaRemount(page: Page, mode: "mantine" | "legacy", seed: Row[]) {
  await mockDashboardApi(page);
  await mockSettingsApi(page);
  await mockBrandingApi(page);
  await mockEntityApi(page);
  await page.addInitScript(
    (value) => {
      localStorage.setItem("campaigns.ui", value.mode);
      localStorage.setItem("i18nextLng", "en-US");
    },
    { mode },
  );
  const store: Row[] = [...seed];
  const requests: URL[] = [];
  const setTotal = (n: number) => store.splice(0, store.length, ...seed.slice(0, n));
  await page.route("**/api/admin/campaigns?**", async (route) => {
    const url = new URL(route.request().url());
    requests.push(url);
    const limit = Number(url.searchParams.get("limit") ?? 25);
    const offset = Number(url.searchParams.get("offset") ?? 0);
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        limit,
        offset,
        total: store.length,
        rows: store.slice(offset, offset + limit).map((r) => ({ ...r })),
      }),
    });
  });
  return { requests, setTotal };
}

for (const mode of ["mantine", "legacy"] as const) {
  test(`#539 ${mode}: jump to page, total-pages expression and 0-based URL`, async ({ page }) => {
    await prepare(page, mode, rows51);
    await page.goto("/campaigns");
    await expect(page.getByTestId("page-range")).toHaveText("1 - 25 of 51");
    await expect(page.getByTestId("page-total")).toHaveText("1 / 3");

    await jumpInput(page).fill("3");
    await jumpInput(page).press("Enter");
    await expect(page.getByTestId("page-range")).toHaveText("51 - 51 of 51");
    await expect(page.getByTestId("page-total")).toHaveText("3 / 3");
    await expect.poll(() => new URL(page.url()).searchParams.get("page")).toBe("2");
  });

  test(`#539 ${mode}: old 0-based page URLs share and reload to the same page`, async ({ page }) => {
    await prepare(page, mode, rows51);
    // 旧链接 page=1 = 第 2 页（0-based 语义保持，不被改写）。
    await page.goto("/campaigns?page=1&size=25");
    await expect(page.getByTestId("page-range")).toHaveText("26 - 50 of 51");
    await expect.poll(() => new URL(page.url()).searchParams.get("page")).toBe("1");
    await page.reload();
    await expect(page.getByTestId("page-range")).toHaveText("26 - 50 of 51");

    // page=2 = 第 3 页；page=0 = 首屏并被规范化省略。
    await page.goto("/campaigns?page=2&size=25");
    await expect(page.getByTestId("page-range")).toHaveText("51 - 51 of 51");
    await page.goto("/campaigns?page=0&size=25");
    await expect(page.getByTestId("page-range")).toHaveText("1 - 25 of 51");
    await expect.poll(() => new URL(page.url()).searchParams.get("page")).toBeNull();
  });

  test(`#539 ${mode}: an off-range URL re-queries the real last page instead of only clamping`, async ({ page }) => {
    const { requests } = await prepare(page, mode, rows51);
    await page.goto("/campaigns?page=9&size=25");
    await expect(page.getByTestId("page-range")).toHaveText("51 - 51 of 51");
    await expect.poll(() => new URL(page.url()).searchParams.get("page")).toBe("2");
    // 末页行真实落地 + 真实末页（offset=50）确实被请求，避免范围文本“先绿后无行”。
    await expect(page.getByTestId("entity-table")).toContainText("Campaign 51");
    const offsets = requests.map((url) => Number(url.searchParams.get("offset") ?? 0));
    expect(offsets.every((o) => o >= 0 && o <= 100_000)).toBe(true);
    expect(offsets).toContain(50);
  });

  test(`#539 ${mode}: URL pages beyond the offset budget never 400 and settle on the last page`, async ({ page }) => {
    const { requests } = await prepare(page, mode, rows51);
    await page.goto("/campaigns?page=99999999&size=25");
    await expect(page.getByTestId("page-range")).toHaveText("51 - 51 of 51");
    await expect.poll(() => new URL(page.url()).searchParams.get("page")).toBe("2");
    // 末页行真实落地 + 真实末页（offset=50）确实被请求，避免仅断言文本/URL/上界而误绿。
    await expect(page.getByTestId("entity-table")).toContainText("Campaign 51");
    const offsets = requests.map((url) => Number(url.searchParams.get("offset") ?? 0));
    expect(Math.max(...offsets)).toBeLessThanOrEqual(100_000);
    expect(offsets).toContain(50);
  });

  test(`#539 ${mode}: shrink then growth keeps the third page reachable (stale total cache)`, async ({ page }) => {
    const { setStore } = await prepare(page, mode, rows51);
    await page.goto("/campaigns");
    await expect(page.getByTestId("page-range")).toHaveText("1 - 25 of 51");
    // 到第三页（0-based page 2）→ 缓存 {rows:[51], total:51}
    await jumpInput(page).fill("3");
    await jumpInput(page).press("Enter");
    await expect(page.getByTestId("page-range")).toHaveText("51 - 51 of 51");

    // 数据缩减到 26：刷新活动页 → 空行 total=26 → 纠偏到真正的末页（1-based 2）。
    setStore(rows51.slice(0, 26));
    const refresh =
      mode === "mantine" ? page.getByTestId("campaigns-refresh") : page.getByLabel("刷新", { exact: true });
    await refresh.click();
    // 同步加强：等待纠偏重查（offset=25 → total=26）的真实响应与真实 Campaign 26 行，且末页行
    // Campaign 51 不在当前页——不以 placeholder 的“26 - 26 of 26”作为完成信号，避免过早恢复 fixture。
    await expect(page.getByTestId("entity-table")).toContainText("Campaign 26");
    await expect(page.getByTestId("entity-table")).not.toContainText("Campaign 51");
    await expect(page.getByTestId("page-range")).toHaveText("26 - 26 of 26");
    await expect.poll(() => new URL(page.url()).searchParams.get("page")).toBe("1");

    // 数据回升到 51：setStore 只改桩数据、不会主动通知前端——UI 仍只见旧 total=26。
    // 此时直接跳“3”按已知页数（pages=2）clamp 到末页（1-based 2）并停在原地，这是合理语义；
    // 不应为让测试通过而放开未知越界跳页。断言钉住这一诚实 clamp（不凭空显示 51、URL 不前进）。
    setStore(rows51);
    await jumpInput(page).fill("3");
    await jumpInput(page).press("Enter");
    await expect(page.getByTestId("page-range")).toHaveText("26 - 26 of 26");
    await expect.poll(() => new URL(page.url()).searchParams.get("page")).toBe("1");

    // 通过既有刷新（合法操作）获知 total=51：仍停第二页（1-based 2），回升可见为 26 - 50 of 51。
    await refresh.click();
    await expect(page.getByTestId("page-range")).toHaveText("26 - 50 of 51");

    // 真实缓存场景：刷新拿到 total=51 后，第三页可达，不得命中旧 total=26 缓存跳回第二页。
    await jumpInput(page).fill("3");
    await jumpInput(page).press("Enter");
    await expect(page.getByTestId("page-range")).toHaveText("51 - 51 of 51");

    // 复审变体：先访问此前未加载的第一页拿到 51，再直接跳第三页，仍应为 51 - 51 of 51。
    await jumpInput(page).fill("1");
    await jumpInput(page).press("Enter");
    await expect(page.getByTestId("page-range")).toHaveText("1 - 25 of 51");
    await jumpInput(page).fill("3");
    await jumpInput(page).press("Enter");
    await expect(page.getByTestId("page-range")).toHaveText("51 - 51 of 51");
  });

  test(`#539 ${mode}: cache-only variant — newer total learned from an uncached page forces the stale page to re-query`, async ({
    page,
  }) => {
    const { requests, setStore } = await prepare(page, mode, rows51);
    // 起始只见第二页（0-based 1），第一页不加载、无缓存。
    await page.goto("/campaigns?page=1&size=25");
    await expect(page.getByTestId("page-range")).toHaveText("26 - 50 of 51");
    // 跳第三页并缓存 {rows:[51], total:51}。
    await jumpInput(page).fill("3");
    await jumpInput(page).press("Enter");
    await expect(page.getByTestId("page-range")).toHaveText("51 - 51 of 51");
    // 缩减到 26 + 刷新 → 自动回到第二页（缓存空页 total=26，60s 内保持 fresh）。
    setStore(rows51.slice(0, 26));
    const refresh =
      mode === "mantine" ? page.getByTestId("campaigns-refresh") : page.getByLabel("刷新", { exact: true });
    await refresh.click();
    // 同步加强：等待纠偏重查（offset=25 → total=26）的真实响应与真实 Campaign 26 行（无 Campaign 51），
    // 不以 placeholder 的“26 - 26 of 26”作完成信号。
    await expect(page.getByTestId("entity-table")).toContainText("Campaign 26");
    await expect(page.getByTestId("entity-table")).not.toContainText("Campaign 51");
    await expect(page.getByTestId("page-range")).toHaveText("26 - 26 of 26");
    // 数据恢复 51、不刷新：跳此前未加载的第一页 → 真实取到 total=51。
    setStore(rows51);
    await jumpInput(page).fill("1");
    await jumpInput(page).press("Enter");
    await expect(page.getByTestId("page-range")).toHaveText("1 - 25 of 51");
    // 再跳第三页：旧空页缓存 total=26 与导航时刻最新 total=51 冲突 → 必须重新请求 offset=50
    // 并落地真实末页行，而不是命中 60s fresh 的旧缓存显示 26 - 26 of 26。
    const before = requests.length;
    await jumpInput(page).fill("3");
    await jumpInput(page).press("Enter");
    await expect(page.getByTestId("page-range")).toHaveText("51 - 51 of 51");
    await expect(page.getByTestId("entity-table")).toContainText("Campaign 51");
    // 请求经济性：每次实际翻页 ≤1 新请求——此跳目标页（offset=50）由 committed key 刷新恰好 1 次。
    const newOffsets = requests.slice(before).map((url) => Number(url.searchParams.get("offset") ?? 0));
    expect(newOffsets.filter((o) => o === 50)).toHaveLength(1);
  });

  test(`#539 ${mode}: economy — each actual pagination costs ≤1 request; same-page actions cost none`, async ({
    page,
  }) => {
    const { requests } = await prepare(page, mode, rows51);
    await page.goto("/campaigns");
    await expect(page.getByTestId("page-range")).toHaveText("1 - 25 of 51");
    await jumpInput(page).fill("3");
    await jumpInput(page).press("Enter");
    await expect(page.getByTestId("page-range")).toHaveText("51 - 51 of 51");
    // 每次实际翻页 ≤1 新请求：回到已缓存页时目标刷新恰好 1 次（offset=0）。
    const beforeBack = requests.length;
    await jumpInput(page).fill("1");
    await jumpInput(page).press("Enter");
    await expect(page.getByTestId("page-range")).toHaveText("1 - 25 of 51");
    await expect(page.getByTestId("entity-table")).toContainText("Campaign 01");
    const backOffsets = requests.slice(beforeBack).map((url) => Number(url.searchParams.get("offset") ?? 0));
    expect(backOffsets).toHaveLength(1);
    expect(backOffsets[0]).toBe(0);
    // 同页动作（再跳当前页）不产生请求、不触发导航。
    const beforeSame = requests.length;
    await jumpInput(page).fill("1");
    await jumpInput(page).press("Enter");
    await expect(page.getByTestId("page-range")).toHaveText("1 - 25 of 51");
    expect(requests.length).toBe(beforeSame);
  });

  test(`#539 ${mode}: stale conflicting page reuses the in-flight fetch instead of aborting and restarting`, async ({
    page,
  }) => {
    const { requests, setStore } = await prepare(page, mode, rows51);
    // clock.install 冻结时间源（Date/performance），用例内确定性把缓存推进到 stale（>60s）。
    await page.clock.install();
    await page.goto("/campaigns?page=1&size=25");
    await expect(page.getByTestId("page-range")).toHaveText("26 - 50 of 51");
    await jumpInput(page).fill("3");
    await jumpInput(page).press("Enter");
    await expect(page.getByTestId("page-range")).toHaveText("51 - 51 of 51");
    setStore(rows51.slice(0, 26));
    const refresh =
      mode === "mantine" ? page.getByTestId("campaigns-refresh") : page.getByLabel("刷新", { exact: true });
    await refresh.click();
    // 同步加强：等待纠偏重查（offset=25 → total=26）的真实响应与真实 Campaign 26 行（无 Campaign 51），
    // 不以 placeholder 的“26 - 26 of 26”作完成信号。
    await expect(page.getByTestId("entity-table")).toContainText("Campaign 26");
    await expect(page.getByTestId("entity-table")).not.toContainText("Campaign 51");
    await expect(page.getByTestId("page-range")).toHaveText("26 - 26 of 26");
    setStore(rows51);
    await jumpInput(page).fill("1");
    await jumpInput(page).press("Enter");
    await expect(page.getByTestId("page-range")).toHaveText("1 - 25 of 51");
    // 推进 61s：目标空页缓存变 stale；导航会因 stale 自行启动 fetch（refetchOnMount）。
    await page.clock.fastForward(61_000);
    const before = requests.length;
    await jumpInput(page).fill("3");
    await jumpInput(page).press("Enter");
    await expect(page.getByTestId("page-range")).toHaveText("51 - 51 of 51");
    await expect(page.getByTestId("entity-table")).toContainText("Campaign 51");
    // cancelRefetch:false：in-flight 的重查被复用，不 abort/restart → 恰好 1 次 offset=50 请求。
    const newOffsets = requests.slice(before).map((url) => Number(url.searchParams.get("offset") ?? 0));
    expect(newOffsets.filter((o) => o === 50)).toHaveLength(1);
  });

  test(`#539 ${mode}: rapid forward navigation p3→p4 refreshes each target once and never shows stale totals`, async ({
    page,
  }) => {
    const seed = Array.from({ length: 100 }, (_, i) => ({
      id: `c-${i + 1}`,
      name: `Campaign ${String(i + 1).padStart(3, "0")}`,
      state: "active",
      created_at: "2026-11-28T00:00:00Z",
    }));
    await mockDashboardApi(page);
    await mockSettingsApi(page);
    await mockBrandingApi(page);
    await mockEntityApi(page);
    // 语言按模式固定（与共享 prepare 同语义）。
    await page.addInitScript(
      (value) => {
        localStorage.setItem("campaigns.ui", value.mode);
        localStorage.setItem("i18nextLng", value.lang);
      },
      { mode, lang: mode === "mantine" ? "en-US" : "zh-CN" },
    );
    const store: Row[] = [...seed];
    const requests: URL[] = [];
    await page.route("**/api/admin/campaigns?**", async (route) => {
      const url = new URL(route.request().url());
      requests.push(url);
      const offset = Number(url.searchParams.get("offset") ?? 0);
      // 受控延迟：p3（offset=50）响应慢 300ms，制造“进入 p3 后立即 p4”的 in-flight 窗口。
      if (offset === 50) await new Promise((resolve) => setTimeout(resolve, 300));
      const limit = Number(url.searchParams.get("limit") ?? 25);
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          limit,
          offset,
          total: store.length,
          rows: store.slice(offset, offset + limit).map((r) => ({ ...r })),
        }),
      });
    });
    await page.goto("/campaigns");
    await expect(page.getByTestId("page-range")).toHaveText("1 - 25 of 100");
    // 预热 p4：缓存 [3] total=100（fresh）。
    await jumpInput(page).fill("4");
    await jumpInput(page).press("Enter");
    await expect(page.getByTestId("page-range")).toHaveText("76 - 100 of 100");
    await expect(page.getByTestId("entity-table")).toContainText("Campaign 100");
    // 进入 p3（响应延迟 300ms 中）立即 p4：p4 必须重查其目标页——offset=75 恰好 1 次，
    // 最终 rows/total/URL 正确（不显示 p3 旧缓存 total，不被 p3 占位吞掉新导航）。
    const before = requests.length;
    await jumpInput(page).fill("3");
    await jumpInput(page).press("Enter");
    await jumpInput(page).fill("4");
    await jumpInput(page).press("Enter");
    await expect(page.getByTestId("page-range")).toHaveText("76 - 100 of 100");
    await expect(page.getByTestId("entity-table")).toContainText("Campaign 100");
    await expect.poll(() => new URL(page.url()).searchParams.get("page")).toBe("3");
    const rapidOffsets = requests.slice(before).map((url) => Number(url.searchParams.get("offset") ?? 0));
    expect(rapidOffsets.filter((o) => o === 75)).toHaveLength(1); // p4 确切一次请求
    expect(rapidOffsets.filter((o) => o === 50)).toHaveLength(1); // p3 启动一次（不重复）
    expect(rapidOffsets.length).toBeLessThanOrEqual(2);
  });

  test(`#539 ${mode}: offset budget and last-page settle hold at sizes 500 and 1000`, async ({ page }) => {
    const seed = Array.from({ length: 1001 }, (_, i) => ({
      id: `c-${i + 1}`,
      name: `Campaign ${String(i + 1).padStart(4, "0")}`,
      state: "active",
      created_at: "2026-11-28T00:00:00Z",
    }));
    for (const size of [500, 1000]) {
      const { requests } = await prepare(page, mode, seed);
      // 预算外 URL → clamp 到 size 对应的最大页（offset=100000）→ 空页 → 纠偏到真实末页并落地末页行。
      await page.goto(`/campaigns?page=99999999&size=${size}`);
      await expect(page.getByTestId("page-range")).toHaveText("1001 - 1001 of 1001");
      await expect(page.getByTestId("entity-table")).toContainText("Campaign 1001");
      const requestsHere = requests.slice();
      const offsets = requestsHere.map((url) => Number(url.searchParams.get("offset") ?? 0));
      expect(offsets.every((o) => o >= 0 && o <= 100_000)).toBe(true);
      const limits = requestsHere.map((url) => Number(url.searchParams.get("limit") ?? 0));
      expect(limits.every((l) => l === size)).toBe(true);
      expect(offsets).toContain(100_000); // clamp 后的预算边界首查
      expect(offsets).toContain(1000); // 真实末页（offset=1000）被请求
    }
  });

  test(`#539 ${mode}: SPA re-entry — cached empty total 26 re-reads the original page after growth to 51`, async ({
    page,
  }) => {
    // C02：先以空页缓存（total=26）访问旧链接并被纠偏，SPA 离开后数据真实回升 51，
    // 60s 内同一文档重入旧链接 → 必须重读原目标（offset=50 恰 1 次，不再只发 offset=25）。
    const { requests, setTotal } = await prepareSpaRemount(page, mode, rows51);
    setTotal(26);
    // 初访旧链接：第 3 页空响应 total=26 → 纠偏真实末页（1-based 2），真实行落地。
    await page.goto("/campaigns?page=2&size=25");
    await expect(page.getByTestId("entity-table")).toContainText("Campaign 26");
    await expect(page.getByTestId("entity-table")).not.toContainText("Campaign 51");
    await expect(page.getByTestId("page-range")).toHaveText("26 - 26 of 26");
    await expect.poll(() => new URL(page.url()).searchParams.get("page")).toBe("1");
    expect(requests.some((url) => url.searchParams.get("offset") === "50")).toBe(true);
    // SPA 离开到 Dashboard（不刷新文档）。
    await page.getByRole("link", { name: "Dashboard", exact: true }).click({ timeout: 5000 });
    await expect.poll(() => new URL(page.url()).pathname).toBe("/");
    const marker = await page.evaluate(() => {
      document.documentElement.dataset.spaProbe = String(Math.random());
      return document.documentElement.dataset.spaProbe;
    });
    setTotal(51);
    // 同一文档内重入旧链接（应用 history 监听器处理，不整页刷新）。
    const before = requests.length;
    await page.evaluate((url) => {
      const state = { ...history.state, idx: (history.state?.idx ?? 0) + 1, key: "spa-reopen-51" };
      history.pushState(state, "", url);
      dispatchEvent(new PopStateEvent("popstate", { state }));
    }, "/campaigns?page=2&size=25");
    await expect(page.getByTestId("page-range")).toHaveText("51 - 51 of 51");
    await expect(page.getByTestId("entity-table")).toContainText("Campaign 51");
    await expect(page.getByTestId("entity-table")).not.toContainText("Campaign 26");
    await expect.poll(() => new URL(page.url()).searchParams.get("page")).toBe("2");
    const reopenOffsets = requests.slice(before).map((url) => Number(url.searchParams.get("offset") ?? 0));
    expect(reopenOffsets).toEqual([50]); // 只重读原目标一次，不纠偏去 offset=25
    expect(await page.evaluate(() => document.documentElement.dataset.spaProbe)).toBe(marker); // 同一文档
  });

  test(`#539 ${mode}: SPA re-entry — still-out-of-range target re-reads first, then settles on the real last page`, async ({
    page,
  }) => {
    const { requests, setTotal } = await prepareSpaRemount(page, mode, rows51);
    setTotal(26);
    await page.goto("/campaigns?page=2&size=25");
    await expect(page.getByTestId("entity-table")).toContainText("Campaign 26");
    await expect(page.getByTestId("page-range")).toHaveText("26 - 26 of 26");
    await expect.poll(() => new URL(page.url()).searchParams.get("page")).toBe("1");
    await page.getByRole("link", { name: "Dashboard", exact: true }).click({ timeout: 5000 });
    await expect.poll(() => new URL(page.url()).pathname).toBe("/");
    const marker = await page.evaluate(() => {
      document.documentElement.dataset.spaProbe = String(Math.random());
      return document.documentElement.dataset.spaProbe;
    });
    // 真实数据仍为 26（旧链接越界保持）：重入应先重读原目标，凭真实响应再纠偏，而不是旧缓存即时纠偏。
    const before = requests.length;
    await page.evaluate((url) => {
      const state = { ...history.state, idx: (history.state?.idx ?? 0) + 1, key: "spa-reopen-26" };
      history.pushState(state, "", url);
      dispatchEvent(new PopStateEvent("popstate", { state }));
    }, "/campaigns?page=2&size=25");
    await expect(page.getByTestId("entity-table")).toContainText("Campaign 26");
    await expect(page.getByTestId("entity-table")).not.toContainText("Campaign 51");
    await expect(page.getByTestId("page-range")).toHaveText("26 - 26 of 26");
    await expect.poll(() => new URL(page.url()).searchParams.get("page")).toBe("1");
    const reopenOffsets = requests.slice(before).map((url) => Number(url.searchParams.get("offset") ?? 0));
    expect(reopenOffsets).toEqual([50, 25]); // 先 offset=50 重读原目标，真实 total 仍 26 再 offset=25 纠偏落行
    expect(await page.evaluate(() => document.documentElement.dataset.spaProbe)).toBe(marker);
  });

  test(`#539 ${mode}: SPA re-entry — legal fresh in-range cache is reused with zero extra requests`, async ({
    page,
  }) => {
    const { requests } = await prepareSpaRemount(page, mode, rows51);
    await page.goto("/campaigns");
    await expect(page.getByTestId("page-range")).toHaveText("1 - 25 of 51");
    await jumpInput(page).fill("3");
    await jumpInput(page).press("Enter");
    await expect(page.getByTestId("page-range")).toHaveText("51 - 51 of 51");
    await page.getByRole("link", { name: "Dashboard", exact: true }).click({ timeout: 5000 });
    await expect.poll(() => new URL(page.url()).pathname).toBe("/");
    const marker = await page.evaluate(() => {
      document.documentElement.dataset.spaProbe = String(Math.random());
      return document.documentElement.dataset.spaProbe;
    });
    // 合法热缓存负控：重入目标在 fresh 窗口内且未越界 → 直接复用，0 新请求。
    const before = requests.length;
    await page.evaluate((url) => {
      const state = { ...history.state, idx: (history.state?.idx ?? 0) + 1, key: "spa-reopen-hot" };
      history.pushState(state, "", url);
      dispatchEvent(new PopStateEvent("popstate", { state }));
    }, "/campaigns?page=2&size=25");
    await expect(page.getByTestId("page-range")).toHaveText("51 - 51 of 51");
    await expect(page.getByTestId("entity-table")).toContainText("Campaign 51");
    await expect.poll(() => new URL(page.url()).searchParams.get("page")).toBe("2");
    expect(requests.length).toBe(before); // 0 新请求
    expect(await page.evaluate(() => document.documentElement.dataset.spaProbe)).toBe(marker);
  });

  test(`#539 ${mode}: keyboard completes page jumps (Enter, Home, End)`, async ({ page }) => {
    await prepare(page, mode, rows51);
    await page.goto("/campaigns");
    await jumpInput(page).fill("3");
    await jumpInput(page).press("Enter");
    await expect(page.getByTestId("page-range")).toHaveText("51 - 51 of 51");
    await expect(page.getByTestId("page-total")).toHaveText("3 / 3");

    await jumpInput(page).press("End");
    await expect(page.getByTestId("page-range")).toHaveText("51 - 51 of 51");
    await jumpInput(page).press("Home");
    await expect(page.getByTestId("page-range")).toHaveText("1 - 25 of 51");
  });

  test(`#539 ${mode}: pager stays usable and inside the viewport on a narrow screen`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await prepare(page, mode, rows51);
    await page.goto("/campaigns");
    await expect(pager(page, mode)).toBeVisible();
    await expect(jumpInput(page)).toBeVisible();
    await expect(page.getByTestId("page-total")).toHaveText("1 / 3");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  });
}

test("#539 mantine: implicit size 250 (Offers) clamps URL page within the offset budget and reaches the real last page", async ({
  page,
}) => {
  // Offers/Landings 缺 size 时实际页大小 250（ENTITY_UI），parser 预算 clamp 必须与真实请求同源：
  // ?page=401 → clamp 到 400（offset=100000）→ 空页 total=251 → 纠偏到真实末页（offset=250，末页行落地）。
  const seed = Array.from({ length: 251 }, (_, i) => ({
    id: `o-${i + 1}`,
    name: `Offer ${String(i + 1).padStart(3, "0")}`,
    state: "active",
    created_at: "2026-11-28T00:00:00Z",
  }));
  await mockDashboardApi(page);
  await mockSettingsApi(page);
  await mockBrandingApi(page);
  await mockEntityApi(page);
  // mockEntityApi 把 offers.ui 置为 legacy；此测试显式钉回 Mantine（晚注册的 init script 生效）。
  await page.addInitScript(() => {
    localStorage.setItem("offers.ui", "mantine");
    localStorage.setItem("i18nextLng", "en-US");
  });
  const store: Row[] = [...seed];
  const requests: URL[] = [];
  await page.route("**/api/admin/offers?**", async (route) => {
    const url = new URL(route.request().url());
    requests.push(url);
    const limit = Number(url.searchParams.get("limit") ?? 250);
    const offset = Number(url.searchParams.get("offset") ?? 0);
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        limit,
        offset,
        total: store.length,
        rows: store.slice(offset, offset + limit).map((r) => ({ ...r })),
      }),
    });
  });

  await page.goto("/offers?ui=mantine&page=401");
  await expect(page.getByTestId("page-range")).toHaveText("251 - 251 of 251");
  await expect(page.getByTestId("entity-table")).toContainText("Offer 251");
  await expect.poll(() => new URL(page.url()).searchParams.get("page")).toBe("1");
  const offsets = requests.map((url) => Number(url.searchParams.get("offset") ?? 0));
  expect(offsets.every((o) => o >= 0 && o <= 100_000)).toBe(true);
  expect(offsets).toContain(100_000); // clamp 后的预算边界首查
  expect(offsets).toContain(250); // 纠偏后真实末页
});

test("#539 legacy: numbered page buttons with current highlight, ellipsis, first and last", async ({ page }) => {
  const seed = Array.from({ length: 251 }, (_, i) => ({
    id: `c-${i + 1}`,
    name: `Campaign ${String(i + 1).padStart(3, "0")}`,
    state: "active",
    created_at: "2026-11-28T00:00:00Z",
  }));
  const { requests } = await prepare(page, "legacy", seed);
  await page.goto("/campaigns");
  const pagination = page.getByTestId("pagination");
  // 11 页：当前页 1 → 1 2 3 4 5 6 … 11（省略号右侧）。
  await expect(pagination.getByTestId("page-1")).toBeVisible();
  await expect(pagination.getByTestId("page-6")).toBeVisible();
  await expect(pagination.getByTestId("page-11")).toBeVisible();
  await expect(pagination.getByTestId("page-jump")).toBeVisible();
  await expect(pagination.getByTestId("page-1")).toHaveAttribute("aria-current", "page");

  await pagination.getByTestId("page-6").click();
  await expect(page.getByTestId("page-range")).toHaveText("126 - 150 of 251");
  await expect(pagination.getByTestId("page-6")).toHaveAttribute("aria-current", "page");
  // 中间页窗口：1 … 4 5 6 7 8 … 11。
  await expect(pagination.getByTestId("page-4")).toBeVisible();
  await expect(pagination.getByTestId("page-8")).toBeVisible();

  await pagination.getByTestId("page-last").click();
  await expect(page.getByTestId("page-range")).toHaveText("251 - 251 of 251");
  await expect(page.getByTestId("page-total")).toHaveText("11 / 11");

  await pagination.getByTestId("page-first").click();
  await expect(page.getByTestId("page-range")).toHaveText("1 - 25 of 251");
  expect(requests.some((url) => url.searchParams.get("offset") === "250")).toBe(true);
});
