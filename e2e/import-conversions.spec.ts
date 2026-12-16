import { test, expect } from "@playwright/test";
import { validateImportRow } from "../shared/import-conversions";

// #1549 follow-up：导入转化页已双语化，本 spec 的断言沿用英文文案，固定 en-US。
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("i18nextLng", "en-US"));
});

// F7 #10：CSV 上传 → 自动映射 → 服务端预检 → 导入 → 幂等重跑 → 错误报告下载。
// 服务端逐行校验/幂等写由 src/lib/import-conversions.test.ts 与 src/routes/conversions.test.ts 覆盖；
// 此处用路由桩验证前端映射、分片调用与结果呈现。
test("Import conversions: validate, import, idempotent rerun, error report", async ({ page }) => {
  let imports = 0;
  await page.route("**/api/admin/conversions/import", async (route) => {
    const body = (await route.request().postDataJSON()) as { rows: any[]; dryRun?: boolean };
    if (body.dryRun) {
      expect(body.rows.length).toBe(1);
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          dryRun: true,
          total: 1,
          valid: 1,
          inserted: 0,
          skipped: 0,
          failed: 0,
          errors: [],
        }),
      });
      return;
    }
    expect(body.rows.length).toBe(2);
    imports++;
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        dryRun: false,
        total: 2,
        valid: 1,
        inserted: imports === 1 ? 1 : 0,
        skipped: imports === 1 ? 0 : 1,
        failed: 1,
        errors: [
          { row: 2, conversionId: "imp-2", field: "revenue", message: "revenue must be a finite number within ±1e12" },
        ],
      }),
    });
  });

  await page.goto("/maintenance/import");
  await expect(page.getByRole("heading", { name: "Import conversions" })).toBeVisible();

  await page.getByTestId("import-file").setInputFiles({
    name: "conversions.csv",
    mimeType: "text/csv",
    // @ts-ignore 仓库未装 @types/node；Playwright 运行时 Node 提供 Buffer。
    buffer: Buffer.from(
      "conversion_id,click_id,status,revenue,currency\n" +
        "imp-1,click-1,sale,9.5,EUR\n" +
        // #346 起负金额合法（rejected 扣回），非法样本用非数值。
        "imp-2,click-2,rejected,abc,USD\n",
    ),
  });

  await expect(page.getByTestId("import-file-name")).toContainText("conversions.csv · 2 data rows");
  // 自动映射命中：预览显示首行值。
  await expect(page.getByTestId("import-preview")).toContainText("imp-1");
  await expect(page.getByTestId("import-map-conversionId")).toHaveValue("0");
  await expect(page.getByTestId("import-map-clickId")).toHaveValue("1");

  // 本地预校验立即显示非法金额（未调用服务端）。
  await expect(page.getByTestId("import-errors")).toContainText("revenue must be a finite number within ±1e12");

  await page.getByTestId("import-validate").click();
  await expect(page.getByTestId("import-summary")).toContainText("Validated: 1 valid · 0 already exist · 1 invalid");

  await page.getByTestId("import-run").click();
  await expect(page.getByTestId("import-summary")).toContainText("Imported: 1 inserted · 0 skipped · 1 failed");

  // 幂等重跑：同一文件再次导入 → skipped，不新增。
  await page.getByTestId("import-run").click();
  await expect(page.getByTestId("import-summary")).toContainText("Imported: 0 inserted · 1 skipped · 1 failed");

  const download = page.waitForEvent("download");
  await page.getByTestId("import-download-errors").click();
  expect((await download).suggestedFilename()).toContain("import-errors");
});

test("Validate keeps cross-chunk duplicates visible and exports original rows", async ({ page }) => {
  await page.route("**/api/admin/conversions/import", async (route) => {
    const body = route.request().postDataJSON();
    expect(body.dryRun).toBe(true);
    expect(body.rows.length).toBeLessThanOrEqual(200);
    const seen = new Set<string>();
    const errors = body.rows.flatMap((raw: unknown, i: number) => {
      const parsed = validateImportRow(raw, i + 1);
      if ("error" in parsed) return [parsed.error];
      if (seen.has(parsed.rec.conversionId))
        return [
          {
            row: i + 1,
            conversionId: parsed.rec.conversionId,
            field: "conversionId",
            message: "duplicate conversionId within file",
          },
        ];
      seen.add(parsed.rec.conversionId);
      return [];
    });
    await route.fulfill({
      json: {
        ok: true,
        dryRun: true,
        total: body.rows.length,
        valid: body.rows.length - errors.length,
        inserted: 0,
        skipped: 0,
        failed: errors.length,
        errors,
      },
    });
  });
  await page.goto("/maintenance/import");
  const lines = Array.from({ length: 201 }, (_, i) => `${i === 200 ? "id-1" : `id-${i + 1}`},click-${i + 1},10`);
  await page.getByTestId("import-file").setInputFiles({
    name: "boundary.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(["conversion_id,click_id,revenue", ...lines].join("\n")),
  });
  await expect(page.getByTestId("import-errors")).toContainText("duplicate conversionId within file");
  await page.getByTestId("import-validate").click();
  await expect(page.getByTestId("import-summary")).toContainText("Validated: 200 valid · 0 already exist · 1 invalid");
  await expect(page.getByTestId("import-errors")).toContainText("duplicate conversionId within file");
  const downloaded = page.waitForEvent("download");
  await page.getByTestId("import-download-errors").click();
  const stream = await (await downloaded).createReadStream();
  const chunks = [];
  for await (const chunk of stream!) chunks.push(chunk);
  expect(Buffer.concat(chunks).toString("utf8")).toContain("201,id-1,conversionId,duplicate conversionId within file");
});

// ---------------------------------------------------------------------------
// #616 中断恢复浏览器回归：用同一个 401 行文件断在第二片（写前故障 / 提交丢回执），
// 首片已确认保留、错误源行 18 准确、第二片未知 200 / 第三片未发 1；Continue 只发
// 剩余片，不重复已确认片；文件/映射改变后续传失效的负向场景。
// ---------------------------------------------------------------------------

function build401Csv() {
  return [
    "conversion_id,click_id,status,revenue,currency,campaign_id",
    ...Array.from({ length: 401 }, (_, i) =>
      [`i616-${i + 1}`, `click-${i + 1}`, "sale", i === 17 ? "bad" : "11", "USD", ""].join(","),
    ),
  ].join("\n");
}

interface SentChunk {
  firstId: number;
  rowsLen: number;
  aborted: boolean;
  inserted: number;
  skipped: number;
  failed: number;
  errors: Array<{ row: number; conversionId: string; field: string; message: string }>;
}

function processChunk(rows: Array<{ conversionId: string; revenue: string }>, existing: Set<string>, rec: SentChunk) {
  rows.forEach((r, idx) => {
    const within = idx + 1;
    if (r.revenue === "bad") {
      rec.failed++;
      rec.errors.push({
        row: within,
        conversionId: r.conversionId,
        field: "revenue",
        message: "revenue must be a finite number within ±1e12",
      });
      return;
    }
    if (existing.has(r.conversionId)) rec.skipped++;
    else {
      existing.add(r.conversionId);
      rec.inserted++;
    }
  });
}

/** 幂等桩服务端：i616-235 在任务开始前已存在；row18 金额非法。可把第二片断在写前或提交后。
 *  sent 记录每次发出的片：firstId 为首行源号（1/201/401），aborted=true 表示丢回执未回应。 */
function stubImportRoute(
  page: import("@playwright/test").Page,
  secondChunk: "pre-commit" | "post-commit",
  sent: SentChunk[],
) {
  const existing = new Set<string>(["i616-235"]);
  let secondChunkAttempts = 0;
  return page.route("**/api/admin/conversions/import", async (route) => {
    const body = (await route.request().postDataJSON()) as { rows: any[]; dryRun?: boolean };
    if (body.dryRun) {
      await route.fulfill({
        json: {
          ok: true,
          dryRun: true,
          total: body.rows.length,
          valid: body.rows.length,
          inserted: 0,
          skipped: 0,
          failed: 0,
          errors: [],
        },
      });
      return;
    }
    const rows = body.rows as Array<{ conversionId: string; revenue: string }>;
    const rec: SentChunk = {
      firstId: Number(rows[0].conversionId.replace("i616-", "")),
      rowsLen: rows.length,
      aborted: false,
      inserted: 0,
      skipped: 0,
      failed: 0,
      errors: [],
    };
    sent.push(rec);
    if (rec.firstId === 201) {
      secondChunkAttempts++;
      if (secondChunkAttempts === 1) {
        if (secondChunk === "pre-commit") {
          // 写前故障：不提交，响应丢失 → 第二片 unknown、未落库。
          rec.aborted = true;
          await route.abort("failed");
          return;
        }
        // 提交丢回执：先落库，再把 HTTP 回执丢弃。
        processChunk(rows, existing, rec);
        rec.aborted = true;
        await route.abort("failed");
        return;
      }
    }
    processChunk(rows, existing, rec);
    await route.fulfill({
      status: 200,
      json: {
        ok: true,
        dryRun: false,
        total: rows.length,
        valid: rows.length - rec.errors.length,
        inserted: rec.inserted,
        skipped: rec.skipped,
        failed: rec.failed,
        errors: rec.errors,
      },
    });
  });
}

async function upload401(page: import("@playwright/test").Page) {
  await page.goto("/maintenance/import");
  await page.getByTestId("import-file").setInputFiles({
    name: "i616.csv",
    mimeType: "text/csv",
    // @ts-ignore 仓库未装 @types/node；Playwright 运行时 Node 提供 Buffer。
    buffer: Buffer.from(build401Csv()),
  });
  await expect(page.getByTestId("import-file-name")).toContainText("i616.csv · 401 data rows");
}

test("resume after pre-commit fault keeps confirmed, marks second unknown & third unsent, Continue replays without duplicates", async ({
  page,
}) => {
  const sent: SentChunk[] = [];
  await stubImportRoute(page, "pre-commit", sent);
  await upload401(page);

  await page.getByTestId("import-run").click();
  // 首片已确认（199 插入 + 1 失败，源行 18）；第二片已发送结果未知（200）；第三片未发（1）。
  await expect(page.getByTestId("import-summary")).toContainText("Confirmed: 199 inserted");
  await expect(page.getByTestId("import-summary")).toContainText(
    "Sent, result unknown: 200 rows · Not yet sent: 1 rows",
  );
  await expect(page.getByTestId("import-errors")).toContainText("18");
  await expect(page.getByTestId("import-errors")).toContainText("i616-18");
  // 只发出首片 + 第二片首attempt（aborted，写前未落库）。
  expect(sent.map((s) => s.firstId)).toEqual([1, 201]);
  expect(sent[1].aborted).toBe(true);
  expect(sent[1].inserted).toBe(0);

  // Continue 出现在途断点，只补发第二、三片。
  await expect(page.getByTestId("import-continue")).toBeVisible();
  await page.getByTestId("import-continue").click();
  await expect(page.getByTestId("import-summary")).toContainText("Imported: 399 inserted · 0 skipped · 1 failed");
  await expect(page.getByTestId("import-summary")).toContainText("1 row(s) reported as skipped by a replayed request");
  // 已确认首片没有重放（firstId 1 只出现一次）；第二片重放 + 第三片补齐。
  expect(sent.map((s) => s.firstId)).toEqual([1, 201, 201, 401]);
  expect(sent.filter((s) => s.firstId === 1)).toHaveLength(1);
  // 已确认失败行（源行 18）保留并可下载。
  await expect(page.getByTestId("import-errors")).toContainText("18");
  const download = page.waitForEvent("download");
  await page.getByTestId("import-download-errors").click();
  expect((await download).suggestedFilename()).toContain("import-errors");
});

test("resume after post-commit loss reports the whole second chunk as already existed at replay", async ({ page }) => {
  const sent: SentChunk[] = [];
  await stubImportRoute(page, "post-commit", sent);
  await upload401(page);

  await page.getByTestId("import-run").click();
  await expect(page.getByTestId("import-summary")).toContainText("Confirmed: 199 inserted");
  await expect(page.getByTestId("import-summary")).toContainText(
    "Sent, result unknown: 200 rows · Not yet sent: 1 rows",
  );
  // 丢回执前第二片已提交 199 行（预存 i616-235 计 skipped）。
  expect(sent.map((s) => s.firstId)).toEqual([1, 201]);
  expect(sent[1].aborted).toBe(true);
  expect(sent[1].inserted).toBe(199);

  await page.getByTestId("import-continue").click();
  // 第二片提交丢回执后在重放时已存在 → 200 条归入重放 skipped；第三片 1 插入。
  await expect(page.getByTestId("import-summary")).toContainText("Imported: 200 inserted · 0 skipped · 1 failed");
  await expect(page.getByTestId("import-summary")).toContainText(
    "200 row(s) reported as skipped by a replayed request",
  );
  expect(sent.map((s) => s.firstId)).toEqual([1, 201, 201, 401]);
});

test("changing the column mapping invalidates resume but keeps the confirmed summary", async ({ page }) => {
  const sent: SentChunk[] = [];
  await stubImportRoute(page, "pre-commit", sent);
  await upload401(page);

  await page.getByTestId("import-run").click();
  await expect(page.getByTestId("import-summary")).toContainText("Confirmed: 199 inserted");
  await expect(page.getByTestId("import-continue")).toBeVisible();

  // 改变列映射 → 指纹变化 → 续传失效（Continue 消失），已确认摘要保留。
  await page.selectOption('[data-testid="import-map-currency"]', "3");
  await expect(page.getByTestId("import-continue")).toHaveCount(0);
  await expect(page.getByTestId("import-summary")).toContainText("Confirmed: 199 inserted");
});

test("mapping changed and reverted does not revive the old interrupted run", async ({ page }) => {
  const sent: SentChunk[] = [];
  await stubImportRoute(page, "pre-commit", sent);
  await upload401(page);

  await page.getByTestId("import-run").click();
  await expect(page.getByTestId("import-summary")).toContainText("Confirmed: 199 inserted");
  await expect(page.getByTestId("import-continue")).toBeVisible();

  // 金额映射 A→空→A：指纹回到原值，但代已前进 → 旧 run 不复活，也不发第三片。
  await page.selectOption('[data-testid="import-map-revenue"]', "");
  await page.selectOption('[data-testid="import-map-revenue"]', "3");
  await expect(page.getByTestId("import-continue")).toHaveCount(0);
  expect(sent.map((s) => s.firstId)).toEqual([1, 201]);
  expect(sent.some((s) => s.firstId === 401)).toBe(false);
  // 旧 in-flight 结束（running 已清）后 Import 重新可用，新代导入能跑出新结果。
  await expect(page.getByTestId("import-run")).toBeEnabled();
  const before = sent.length;
  await page.getByTestId("import-run").click();
  await expect(page.getByTestId("import-summary")).toContainText("Imported:");
  expect(sent.length).toBeGreaterThan(before);
});

test("replacing with same-name but different-content file clears the old run and its errors", async ({ page }) => {
  const sent: SentChunk[] = [];
  await stubImportRoute(page, "pre-commit", sent);
  await upload401(page);
  await page.getByTestId("import-run").click();
  await expect(page.getByTestId("import-summary")).toContainText("Confirmed: 199 inserted");
  await expect(page.getByTestId("import-errors")).toContainText("i616-18");

  // 同名但内容不同的文件（tid 全改 next-*）：旧 run/错误表/摘要/Continue 立即清掉，晚回执不回灌。
  await page.getByTestId("import-file").setInputFiles({
    name: "i616.csv",
    mimeType: "text/csv",
    // @ts-ignore 仓库未装 @types/node；Playwright 运行时 Node 提供 Buffer。
    buffer: Buffer.from("conversion_id,click_id,revenue\nnext-1,click-1,10\nnext-2,click-2,10\n"),
  });
  await expect(page.getByTestId("import-file-name")).toContainText("i616.csv · 2 data rows");
  await expect(page.getByTestId("import-summary")).toHaveCount(0);
  await expect(page.getByTestId("import-errors")).toHaveCount(0);
  await expect(page.getByTestId("import-continue")).toHaveCount(0);
  // 旧实例已失效，新文件可正常导入。
  await expect(page.getByTestId("import-run")).toBeEnabled();
});

test("synchronous double-click sends only one first-chunk request", async ({ page }) => {
  let sends = 0;
  await page.route("**/api/admin/conversions/import", async (route) => {
    const body = route.request().postDataJSON() as { rows: any[]; dryRun?: boolean };
    if (body.dryRun) {
      await route.fulfill({
        json: {
          ok: true,
          dryRun: true,
          total: body.rows.length,
          valid: body.rows.length,
          inserted: 0,
          skipped: 0,
          failed: 0,
          errors: [],
        },
      });
      return;
    }
    sends++;
    await route.fulfill({
      json: {
        ok: true,
        dryRun: false,
        total: body.rows.length,
        valid: body.rows.length,
        inserted: body.rows.length,
        skipped: 0,
        failed: 0,
        errors: [],
      },
    });
  });
  await page.goto("/maintenance/import");
  await page.getByTestId("import-file").setInputFiles({
    name: "dup.csv",
    mimeType: "text/csv",
    // @ts-ignore 仓库未装 @types/node；Playwright 运行时 Node 提供 Buffer。
    buffer: Buffer.from("conversion_id,click_id,revenue\nc1,k1,10\nc2,k2,10\nc3,k3,10\n"),
  });
  // 同一 JS 任务内连点两次：busyRef 同步锁应只推进一次。
  await page.locator('[data-testid="import-run"]').evaluate((el) => {
    (el as HTMLElement).click();
    (el as HTMLElement).click();
  });
  await expect(page.getByTestId("import-summary")).toContainText("Imported: 3 inserted");
  expect(sends).toBe(1);
});

test("a short 2xx receipt keeps the first chunk unknown and stops", async ({ page }) => {
  let calls = 0;
  await page.route("**/api/admin/conversions/import", async (route) => {
    const body = route.request().postDataJSON() as { rows: any[]; dryRun?: boolean };
    if (body.dryRun) {
      await route.fulfill({
        json: {
          ok: true,
          dryRun: true,
          total: body.rows.length,
          valid: body.rows.length,
          inserted: 0,
          skipped: 0,
          failed: 0,
          errors: [],
        },
      });
      return;
    }
    calls++;
    const len = body.rows.length;
    // 契约不变量破坏：200 行只确认 1 行 → 首片不确认、不再发后续片。
    await route.fulfill({
      status: 200,
      json: { ok: true, dryRun: false, total: len, valid: len, inserted: 1, skipped: 0, failed: 0, errors: [] },
    });
  });
  await upload401(page);
  await page.getByTestId("import-run").click();
  await expect(page.getByTestId("import-summary")).toContainText("Confirmed: 0 inserted");
  await expect(page.getByTestId("import-summary")).toContainText(
    "Sent, result unknown: 200 rows · Not yet sent: 201 rows",
  );
  expect(calls).toBe(1);
});

test("after a real import, Validate shows the current preflight summary instead of the old import", async ({
  page,
}) => {
  await page.route("**/api/admin/conversions/import", async (route) => {
    const body = route.request().postDataJSON() as { rows: any[]; dryRun?: boolean };
    if (body.dryRun) {
      await route.fulfill({
        json: {
          ok: true,
          dryRun: true,
          total: body.rows.length,
          valid: body.rows.length,
          inserted: 0,
          skipped: 0,
          failed: 0,
          errors: [],
        },
      });
      return;
    }
    await route.fulfill({
      json: {
        ok: true,
        dryRun: false,
        total: body.rows.length,
        valid: body.rows.length,
        inserted: body.rows.length,
        skipped: 0,
        failed: 0,
        errors: [],
      },
    });
  });
  await page.goto("/maintenance/import");
  await page.getByTestId("import-file").setInputFiles({
    name: "revalidate.csv",
    mimeType: "text/csv",
    // @ts-ignore 仓库未装 @types/node；Playwright 运行时 Node 提供 Buffer。
    buffer: Buffer.from("conversion_id,click_id,revenue\nc1,k1,10\nc2,k2,10\nc3,k3,10\n"),
  });
  await page.getByTestId("import-run").click();
  await expect(page.getByTestId("import-summary")).toContainText("Imported: 3 inserted · 0 skipped · 0 failed");
  // 真导入后再 Validate：预检（与本次文件/映射对应）成为主视图，不再显示旧导入汇总。
  await page.getByTestId("import-validate").click();
  await expect(page.getByTestId("import-summary")).toContainText("Validated: 3 valid · 0 already exist · 0 invalid");
  // 旧导入已确认事实仍独立保留显示。
  await expect(page.getByTestId("import-summary")).toContainText("Previous import: 3 inserted · 0 skipped · 0 failed");
});

// ---------------------------------------------------------------------------
// #1547：移动端单列映射 / 同文件重选 / 错误与进度 ARIA 播报 / 错误表截断说明
// ---------------------------------------------------------------------------

test.describe("#1547 Import mobile 375px", () => {
  test.use({ viewport: { width: 375, height: 844 }, isMobile: true, hasTouch: true });

  test("映射区单列、无横向溢出；重选同一文件可再次触发读取", async ({ page }) => {
    await page.goto("/maintenance/import");
    const csv = "conversion_id,click_id,status,revenue,currency\nm-1,click-1,sale,9.5,EUR\n";
    const input = page.getByTestId("import-file");
    // @ts-ignore 仓库未装 @types/node；Playwright 运行时 Node 提供 Buffer。
    await input.setInputFiles({ name: "same.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
    await expect(page.getByTestId("import-file-name")).toContainText("same.csv · 1 data rows");
    await expect(page.getByTestId("import-map-conversionId")).toHaveValue("0");

    // 375px：映射标签纵向排列（第二项在首项下方），不挤压 select。
    const labels = page.getByTestId("import-mapping").locator("label");
    const first = (await labels.nth(0).boundingBox())!;
    const second = (await labels.nth(1).boundingBox())!;
    expect(second.y).toBeGreaterThanOrEqual(first.y + first.height - 1);
    const widths = await page.evaluate(() => ({
      viewport: window.innerWidth,
      document: document.documentElement.scrollWidth,
    }));
    expect(widths).toEqual({ viewport: 375, document: 375 });

    // 改映射后重选同一文件：change 再次触发，自动映射恢复。
    await page.getByTestId("import-map-conversionId").selectOption("");
    await expect(page.getByTestId("import-map-conversionId")).toHaveValue("");
    // @ts-ignore 仓库未装 @types/node；Playwright 运行时 Node 提供 Buffer。
    await input.setInputFiles({ name: "same.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
    await expect(page.getByTestId("import-map-conversionId")).toHaveValue("0");
  });
});

test("#1547 Import：错误 role=alert、进度 role=status、错误表截断说明", async ({ page }) => {
  await page.goto("/maintenance/import");
  // 只有表头 → 明确报错并以 alert 播报（不静默失败）。
  await page.getByTestId("import-file").setInputFiles({
    name: "empty.csv",
    mimeType: "text/csv",
    // @ts-ignore 仓库未装 @types/node；Playwright 运行时 Node 提供 Buffer。
    buffer: Buffer.from("conversion_id,click_id,revenue\n"),
  });
  const errorBox = page.getByTestId("import-error");
  await expect(errorBox).toBeVisible();
  await expect(errorBox).toHaveAttribute("role", "alert");
  await expect(errorBox).toContainText("at least one data row");

  // 超过 50 条错误：表格只渲染前 50 条，并说明截断 + 提示下载完整报告。
  const invalidRows = Array.from({ length: 60 }, (_, i) => `bad-${i + 1},click-${i + 1},abc`).join("\n");
  await page.getByTestId("import-file").setInputFiles({
    name: "many-errors.csv",
    mimeType: "text/csv",
    // @ts-ignore 仓库未装 @types/node；Playwright 运行时 Node 提供 Buffer。
    buffer: Buffer.from(`conversion_id,click_id,revenue\n${invalidRows}\n`),
  });
  await expect(page.getByTestId("import-errors")).toBeVisible();
  await expect(page.getByTestId("import-errors-truncated")).toContainText("Showing the first 50 of 60 issues");
  await expect(page.getByTestId("import-errors-truncated")).toContainText("Download the error report");
});

test("#1547 Import：导入进度通过 role=status 播报", async ({ page }) => {
  let firstChunk = true;
  await page.route("**/api/admin/conversions/import", async (route) => {
    const body = route.request().postDataJSON() as { rows: any[]; dryRun?: boolean };
    if (body.dryRun) {
      return route.fulfill({
        json: {
          ok: true,
          dryRun: true,
          total: body.rows.length,
          valid: body.rows.length,
          inserted: 0,
          skipped: 0,
          failed: 0,
          errors: [],
        },
      });
    }
    if (!firstChunk) await new Promise((resolve) => setTimeout(resolve, 400));
    firstChunk = false;
    return route.fulfill({
      json: {
        ok: true,
        dryRun: false,
        total: body.rows.length,
        valid: body.rows.length,
        inserted: body.rows.length,
        skipped: 0,
        failed: 0,
        errors: [],
      },
    });
  });
  await page.goto("/maintenance/import");
  const lines = Array.from({ length: 201 }, (_, i) => `prog-${i + 1},click-${i + 1},10`).join("\n");
  await page.getByTestId("import-file").setInputFiles({
    name: "progress.csv",
    mimeType: "text/csv",
    // @ts-ignore 仓库未装 @types/node；Playwright 运行时 Node 提供 Buffer。
    buffer: Buffer.from(`conversion_id,click_id,revenue\n${lines}\n`),
  });
  await page.getByTestId("import-run").click();
  const progress = page.getByTestId("import-progress");
  await expect(progress).toBeVisible();
  await expect(progress).toHaveAttribute("role", "status");
  await expect(progress).toContainText("Processed 200 / 201 rows");
  await expect(page.getByTestId("import-summary")).toContainText("Imported: 201 inserted");
  await expect(page.getByTestId("import-summary")).toHaveAttribute("role", "status");
});
