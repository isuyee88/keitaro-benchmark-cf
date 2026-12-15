// import-conversions.test.ts —— 批量导入：逐行校验、dryRun、幂等重跑、部分失败。
import { describe, it, expect } from "vitest";

import { importConversions, validateImportRow } from "./import-conversions";
import { writeConversion } from "./conversions";
import { createTestD1 } from "./testing/sqlite-d1";
import { conversionTypesSchema } from "./settings";

describe("validateImportRow", () => {
  it("必填与类型边界", () => {
    expect(validateImportRow({ conversionId: "c" }, 1)).toMatchObject({
      error: { row: 1, field: "clickId" },
    });
    expect(validateImportRow({ clickId: "k" }, 2)).toMatchObject({
      error: { row: 2, field: "revenue", message: "revenue is required" },
    });
    expect(validateImportRow({ clickId: "k", revenue: 5 }, 2)).toMatchObject({
      rec: { conversionId: "auto:k:sale", clickId: "k", revenue: 5 },
    });
    expect(validateImportRow({ conversionId: "c", clickId: "k", revenue: "bad" }, 3)).toMatchObject({
      error: { field: "revenue" },
    });
    // #346：负值合法（rejected 扣回对冲，Keitaro 口径），不再逐行报错。
    expect(validateImportRow({ conversionId: "c2", clickId: "k2", revenue: -1 }, 3)).toMatchObject({
      rec: { revenue: -1 },
    });
    expect(validateImportRow({ conversionId: "c", clickId: "k", revenue: 5, currency: "EURO" }, 4)).toMatchObject({
      error: { field: "currency" },
    });
    expect(validateImportRow({ conversionId: "c", clickId: "k", revenue: 5, isUnique: "maybe" }, 5)).toMatchObject({
      error: { field: "isUnique" },
    });
  });

  it("CSV 字符串归一：空金额→0、币种大写、布尔别名", () => {
    const r = validateImportRow(
      { conversionId: " c1 ", clickId: " k1 ", revenue: "9.5", cost: "", currency: "eur", isUnique: "yes" },
      1,
    );
    expect("rec" in r && r.rec).toMatchObject({
      conversionId: "c1",
      clickId: "k1",
      revenue: 9.5,
      cost: 0,
      currency: "EUR",
      isUnique: true,
    });
  });
});

describe("importConversions", () => {
  it("queues the configured Source status mapping without changing the stored conversion type", async () => {
    const db = await createTestD1();
    try {
      await db
        .prepare("INSERT INTO sources(id,name,s2s_postback,s2s_statuses,s2s_status_mapping) VALUES(?,?,?,?,?)")
        .bind(7, "Source", "https://source.example/pb?status={status:mapping}", '["sale"]', '{"sale":"converted"}')
        .run();
      const types = conversionTypesSchema.parse({}).items.map((type) => ({ ...type, sendPostback: true }));
      const rows = [
        { conversionId: "import-mapped", clickId: "import-click", sourceId: "7", status: "approved", revenue: 10 },
      ];
      expect(await importConversions(db, rows, false, types)).toMatchObject({ inserted: 1, failed: 0 });
      expect(await importConversions(db, rows, false, types)).toMatchObject({ inserted: 0, skipped: 1 });
      expect((await db.prepare("SELECT status, conversion_type FROM conversions").all()).results).toEqual([
        { status: "approved", conversion_type: "sale" },
      ]);
      expect((await db.prepare("SELECT conversion_id, url, state FROM postback_outbox").all()).results).toEqual([
        { conversion_id: "import-mapped", url: "https://source.example/pb?status=converted", state: "pending" },
      ]);
    } finally {
      db.close();
    }
  });

  it("does not enqueue a Network callback as outbound when importing an Offer conversion", async () => {
    const db = await createTestD1();
    try {
      db.exec(
        'INSERT INTO networks(id,name,postback_url,offer_parameters) VALUES(1,\'Affiliate\',\'https://tracker.example/postback\',\'[{"name":"tid","value":"{click_id}"}]\')',
      );
      db.exec("INSERT INTO offers(id,name,url,network_id) VALUES(1,'Offer','https://offer.example',1)");
      expect(
        await importConversions(
          db,
          [{ conversionId: "network-only", clickId: "click-one", offerId: "1", revenue: 10 }],
          false,
        ),
      ).toMatchObject({ inserted: 1, failed: 0 });
      expect((await db.prepare("SELECT id FROM postback_outbox").all()).results).toEqual([]);
    } finally {
      db.close();
    }
  });
  const rows = [
    { conversionId: "imp-a", clickId: "click-a", status: "sale", revenue: 10, currency: "eur" },
    { conversionId: "imp-b", clickId: "click-b", status: "rejected", revenue: 5 },
    { conversionId: "imp-c", clickId: "click-c", revenue: "bad" },
  ];

  it("uses configured capacity effects and preserves aliased custom conversion types", async () => {
    const db = await createTestD1();
    try {
      const types = conversionTypesSchema.parse({
        items: [
          { id: "sale", name: "Sale", values: ["sale", "approved"], offerCapacity: "ignore" },
          { id: "confirmed", name: "Confirmed", values: ["confirm"], offerCapacity: "increase" },
        ],
      }).items;
      const input = [
        { conversionId: "ignore-sale", clickId: "one", status: "approved", offerId: "1", revenue: 0 },
        { conversionId: "increase-custom", clickId: "two", status: "confirm", offerId: "1", revenue: 0 },
      ];
      expect(await importConversions(db, input, false, types)).toMatchObject({ inserted: 2, failed: 0 });
      expect(
        db.raw
          .prepare(
            "SELECT conversion_id, conversion_type, status_raw, capacity_counted FROM conversions ORDER BY conversion_id",
          )
          .all(),
      ).toEqual([
        { conversion_id: "ignore-sale", conversion_type: "sale", status_raw: "approved", capacity_counted: 0 },
        { conversion_id: "increase-custom", conversion_type: "confirmed", status_raw: "confirm", capacity_counted: 1 },
      ]);
      expect(await importConversions(db, input, false, types)).toMatchObject({ inserted: 0, skipped: 2 });
    } finally {
      db.close();
    }
  });

  it("有效行写入、无效行逐行报错；重跑全部 skipped（幂等）", async () => {
    const db = await createTestD1();
    const first = await importConversions(db, rows, false);
    expect(first).toMatchObject({ dryRun: false, total: 3, valid: 2, inserted: 2, skipped: 0, failed: 1 });
    expect(first.errors).toEqual([expect.objectContaining({ row: 3, conversionId: "imp-c", field: "revenue" })]);
    const stored = db.raw
      .prepare("SELECT conversion_id, status, conversion_type, currency FROM conversions ORDER BY conversion_id")
      .all() as Array<Record<string, unknown>>;
    expect(stored).toEqual([
      { conversion_id: "imp-a", status: "approved", conversion_type: "sale", currency: "EUR" },
      { conversion_id: "imp-b", status: "rejected", conversion_type: "rejected", currency: "USD" },
    ]);

    const second = await importConversions(db, rows.slice(0, 2), false);
    expect(second).toMatchObject({ inserted: 0, skipped: 2, failed: 0 });
    expect(db.raw.prepare("SELECT COUNT(*) AS n FROM conversions").get()).toEqual({ n: 2 });
  });

  it("导入模式文件内重复不重复写：计 skipped", async () => {
    const db = await createTestD1();
    const r = await importConversions(
      db,
      [
        { conversionId: "dup", clickId: "k1", revenue: 5 },
        { conversionId: "dup", clickId: "k2", revenue: 5 },
      ],
      false,
    );
    expect(r).toMatchObject({ inserted: 1, skipped: 1, failed: 0 });
    expect(db.raw.prepare("SELECT COUNT(*) AS n FROM conversions").get()).toEqual({ n: 1 });
  });

  it("dryRun 不写库：文件内重复报错，库中已存在计 skipped", async () => {
    const db = await createTestD1();
    await importConversions(db, [rows[0]], false);
    const before = db.raw.prepare("SELECT COUNT(*) AS n FROM conversions").get() as { n: number };

    const r = await importConversions(
      db,
      [
        rows[0],
        { conversionId: "imp-new", clickId: "k", revenue: 5 },
        { conversionId: "imp-new", clickId: "k2", revenue: 5 },
      ],
      true,
    );
    expect(r).toMatchObject({ dryRun: true, total: 3, valid: 2, skipped: 1, failed: 1 });
    expect(r.errors).toEqual([expect.objectContaining({ row: 3, message: "duplicate conversionId within file" })]);
    expect(db.raw.prepare("SELECT COUNT(*) AS n FROM conversions").get()).toEqual(before);
  });

  it("单行写失败不中断其余行，failed 计数含写失败", async () => {
    const real = await createTestD1();
    const flaky = {
      batch: real.batch,
      prepare(sql: string) {
        const statement = real.prepare(sql);
        return {
          bind: (...args: unknown[]) => {
            if (sql.includes("INSERT INTO conversions") && args[0] === "imp-a") throw new Error("d1 hiccup");
            return statement.bind(...args);
          },
        };
      },
    } as any;
    const r = await importConversions(flaky, rows.slice(0, 2), false);
    expect(r).toMatchObject({ inserted: 1, skipped: 0, failed: 1 });
    expect(r.errors).toEqual([expect.objectContaining({ row: 1, conversionId: "imp-a", message: "d1 hiccup" })]);
  });

  it("only enqueues outbound callbacks for newly imported conversions", async () => {
    const db = await createTestD1();
    const postbackUrl = "https://partner.example/postback?click={click_id}&tid={conversion_id}";
    await db
      .prepare("INSERT INTO campaigns (id, name, s2s_postbacks) VALUES (?, ?, ?)")
      .bind(
        901,
        "Postback campaign",
        JSON.stringify([{ name: "sale", value: postbackUrl, method: "GET", statuses: ["sale"] }]),
      )
      .run();
    const row = {
      conversionId: "imp-postback",
      clickId: "click-postback",
      campaignId: "901",
      status: "sale",
      revenue: 5,
    };

    const dryRun = await importConversions(db, [row], true);
    expect(dryRun.dryRun).toBe(true);
    expect(await db.prepare("SELECT id FROM postback_outbox").all()).toMatchObject({ results: [] });

    const imported = await importConversions(db, [row], false);
    expect(imported).toMatchObject({ inserted: 1, skipped: 0, failed: 0 });
    const replay = await importConversions(db, [row], false);
    const deliveries = await db
      .prepare("SELECT conversion_id, target_index, method, url, state FROM postback_outbox")
      .all();

    expect(replay).toMatchObject({ inserted: 0, skipped: 1, failed: 0 });
    expect(deliveries.results).toEqual([
      expect.objectContaining({
        conversion_id: "imp-postback",
        target_index: 0,
        method: "GET",
        url: "https://partner.example/postback?click=click-postback&tid=imp-postback",
        state: "pending",
      }),
    ]);

    const previouslyImported = { ...row, conversionId: "imp-existing", clickId: "click-existing" };
    await writeConversion(db, previouslyImported);
    const duplicateExisting = await importConversions(db, [previouslyImported], false);
    const priorDeliveries = await db
      .prepare("SELECT id FROM postback_outbox WHERE conversion_id = ?")
      .bind(previouslyImported.conversionId)
      .all();
    expect(duplicateExisting).toMatchObject({ inserted: 0, skipped: 1, failed: 0 });
    expect(priorDeliveries.results).toEqual([]);
  });

  it("scope collector records only actually-inserted-with-target conversion IDs", async () => {
    const db = await createTestD1();
    try {
      await db
        .prepare("INSERT INTO campaigns (id, name, s2s_postbacks) VALUES (?, ?, ?)")
        .bind(
          902,
          "Scope",
          JSON.stringify([
            {
              name: "sale",
              value: "https://partner.example/pb?tid={conversion_id}",
              method: "GET",
              statuses: ["sale"],
            },
          ]),
        )
        .run();
      const withTarget = {
        conversionId: "scope-target",
        clickId: "click-t",
        campaignId: "902",
        status: "sale",
        revenue: 5,
      };
      const s1: string[] = [];
      await importConversions(db, [withTarget], false, [], s1);
      expect(s1).toEqual(["scope-target"]);
      // 重跑（skipped）不再进入 scope。
      const s2: string[] = [];
      await importConversions(db, [withTarget], false, [], s2);
      expect(s2).toEqual([]);
      // 无目标的新行不进入 scope。
      const s3: string[] = [];
      await importConversions(db, [{ conversionId: "no-target", clickId: "k", revenue: 5 }], false, [], s3);
      expect(s3).toEqual([]);
      // dryRun 不进入 scope。
      const s4: string[] = [];
      await importConversions(db, [withTarget], true, [], s4);
      expect(s4).toEqual([]);
    } finally {
      db.close();
    }
  });

  it("a mixed chunk collects exact inserted-with-target scope and keeps the public receipt", async () => {
    const real = await createTestD1();
    try {
      await real
        .prepare("INSERT INTO campaigns (id, name, s2s_postbacks) VALUES (?, ?, ?)")
        .bind(
          903,
          "Mix",
          JSON.stringify([
            {
              name: "sale",
              value: "https://partner.example/pb?tid={conversion_id}",
              method: "GET",
              statuses: ["sale"],
            },
          ]),
        )
        .run();
      // 预置一个"库中已存在"的带目标转换。
      await importConversions(
        real,
        [{ conversionId: "db-dup", clickId: "kdb", campaignId: "903", status: "sale", revenue: 5 }],
        false,
      );
      // 只对写入 stage 的某个 id 注入失败，其余走真实 SQLite。
      const flaky = {
        batch: real.batch,
        prepare(sql: string) {
          const stmt = real.prepare(sql);
          return {
            bind: (...args: unknown[]) => {
              if (sql.includes("INSERT INTO conversions") && args[0] === "write-fail") throw new Error("d1 hiccup");
              return stmt.bind(...args);
            },
          };
        },
      } as any;
      const scope: string[] = [];
      const rows = [
        { conversionId: "new-has-target", clickId: "a", campaignId: "903", status: "sale", revenue: 5 }, // 插入且有目标
        { conversionId: "new-has-target", clickId: "a2", revenue: 5 }, // 片内重复(Skipped)
        { conversionId: "new-no-target", clickId: "b", revenue: 5 }, // 插入但无目标
        {
          conversionId: "db-dup",
          clickId: "kdb",
          campaignId: "903",
          status: "sale",
          revenue: 5,
        }, // 库中已存在(与预置同 click，归属一致 → Skipped)
        { conversionId: "", clickId: "c" }, // 无效输入(Failed)
        { conversionId: "write-fail", clickId: "d", campaignId: "903", status: "sale", revenue: 5 }, // 写失败(Failed)
      ];
      const result = await importConversions(flaky, rows, false, [], scope);
      expect(scope).toEqual(["new-has-target"]);
      expect(result).toMatchObject({ dryRun: false, total: 6, valid: 4, inserted: 2, skipped: 2, failed: 2 });
      expect("scope" in result).toBe(false); // 私有收集器不泄露到公开回执
    } finally {
      real.close();
    }
  });
});
