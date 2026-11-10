import { test, expect } from "@playwright/test";
import { validateImportRow } from "../src/lib/import-conversions";

// F7 #10：CSV 上传 → 自动映射 → 服务端预检 → 导入 → 幂等重跑 → 错误报告下载。
// 服务端逐行校验/幂等写由 src/lib/import-conversions.test.ts 与 src/routes/conversions.test.ts 覆盖；
// 此处用路由桩验证前端映射、分片调用与结果呈现。
test("Import conversions: validate, import, idempotent rerun, error report", async ({ page }) => {
  let imports = 0;
  await page.route("**/api/admin/conversions/import", async (route) => {
    const body = (await route.request().postDataJSON()) as { rows: any[]; dryRun?: boolean };
    expect(body.rows.length).toBe(2);
    if (body.dryRun) {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          dryRun: true,
          total: 2,
          valid: 1,
          inserted: 0,
          skipped: 0,
          failed: 1,
          errors: [
            { row: 2, conversionId: "imp-2", field: "revenue", message: "revenue must be a non-negative number" },
          ],
        }),
      });
      return;
    }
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
        errors: [{ row: 2, conversionId: "imp-2", field: "revenue", message: "revenue must be a non-negative number" }],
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
        "imp-2,click-2,rejected,-1,USD\n",
    ),
  });

  await expect(page.getByTestId("import-file-name")).toContainText("conversions.csv · 2 data rows");
  // 自动映射命中：预览显示首行值。
  await expect(page.getByTestId("import-preview")).toContainText("imp-1");
  await expect(page.getByTestId("import-map-conversionId")).toHaveValue("0");
  await expect(page.getByTestId("import-map-clickId")).toHaveValue("1");

  // 本地预校验立即显示非法金额（未调用服务端）。
  await expect(page.getByTestId("import-errors")).toContainText("revenue must be a non-negative number");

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
  const lines = Array.from({ length: 201 }, (_, i) => `${i === 200 ? "id-1" : `id-${i + 1}`},click-${i + 1}`);
  await page
    .getByTestId("import-file")
    .setInputFiles({
      name: "boundary.csv",
      mimeType: "text/csv",
      buffer: Buffer.from(["conversion_id,click_id", ...lines].join("\n")),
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
