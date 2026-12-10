import { expect, it } from "vitest";
import { createTestD1 } from "./testing/sqlite-d1";
import { writeConversion, writePostbackConversion } from "./conversions";
const original = {
  conversionId: "tid",
  clickId: "click",
  campaignId: "1",
  offerId: "2",
  flowId: "3",
  status: "sale",
  revenue: 10,
};
it("freezes tid and click attribution but allows amount updates", async () => {
  const db = await createTestD1();
  await writePostbackConversion(db, original);
  await writePostbackConversion(db, { ...original, revenue: 20 });
  for (const changed of [{ clickId: "other" }, { campaignId: "9" }, { offerId: "9" }, { flowId: "9" }]) {
    await expect(writePostbackConversion(db, { ...original, ...changed, revenue: 99 })).rejects.toThrow(
      "attribution conflict",
    );
  }
  expect(await db.prepare("SELECT click_id,campaign_id,offer_id,flow_id,revenue FROM conversions").first()).toEqual({
    click_id: "click",
    campaign_id: "1",
    offer_id: "2",
    flow_id: "3",
    revenue: 20,
  });
  expect(await db.prepare("SELECT campaign_id,offer_id,flow_id FROM conversion_attribution").first()).toEqual({
    campaign_id: "1",
    offer_id: "2",
    flow_id: "3",
  });
});
it("new tid cannot reattribute an existing click; optional empty fields are filled once", async () => {
  const db = await createTestD1();
  await writePostbackConversion(db, { ...original, flowId: undefined });
  await writePostbackConversion(db, original);
  await expect(writePostbackConversion(db, { ...original, conversionId: "tid2", flowId: "9" })).rejects.toThrow(
    "attribution conflict",
  );
  expect((await db.prepare("SELECT count(*) n FROM conversions").first()).n).toBe(1);
  expect((await db.prepare("SELECT flow_id FROM conversion_attribution").first()).flow_id).toBe("3");
});

it("rolls conversion and outbox back if attribution writing fails", async () => {
  const db = await createTestD1();
  db.raw.exec(
    "CREATE TRIGGER reject_attribution BEFORE INSERT ON conversion_attribution BEGIN SELECT RAISE(ABORT, 'test attribution failure'); END;",
  );
  await expect(
    writePostbackConversion(db, original, [{ url: "https://partner.example/callback", method: "GET" }]),
  ).rejects.toThrow();
  expect((await db.prepare("SELECT count(*) n FROM conversions").first()).n).toBe(0);
  expect((await db.prepare("SELECT count(*) n FROM postback_outbox").first()).n).toBe(0);
});

it("#1188 F2: scopes tid conflict check by networkScope so same tid across networks does not conflict", async () => {
  const db = await createTestD1();
  try {
    const first = await writePostbackConversion(db, {
      ...original,
      conversionId: "shared-tid-100",
      clickId: "click-net-a",
      networkScope: "network:1",
      revenue: 10,
    });
    expect(first).toMatchObject({ inserted: true, changes: 1 });

    // 不同 networkScope 传入完全相同的 tid：两行必须同时共存，互不覆盖！
    const second = await writePostbackConversion(db, {
      ...original,
      conversionId: "shared-tid-100",
      clickId: "click-net-b",
      networkScope: "network:2",
      revenue: 25,
    });
    expect(second).toMatchObject({ inserted: true, changes: 1 });

    const countRow = (await db.prepare("SELECT COUNT(*) AS n FROM conversions").first()) as { n: number };
    expect(countRow.n).toBe(2);

    // 各自独立更新互不影响
    const updateA = await writePostbackConversion(db, {
      ...original,
      conversionId: "shared-tid-100",
      clickId: "click-net-a",
      networkScope: "network:1",
      revenue: 15,
    });
    expect(updateA).toMatchObject({ inserted: false, changes: 1 });

    const rows = (
      await db
        .prepare("SELECT conversion_id, click_id, revenue, network_scope FROM conversions ORDER BY conversion_id")
        .all()
    ).results as Array<{ conversion_id: string; click_id: string; revenue: number; network_scope: string }>;
    expect(rows).toEqual([
      {
        conversion_id: "net:1:shared-tid-100",
        click_id: "click-net-a",
        revenue: 15,
        network_scope: "network:1",
      },
      {
        conversion_id: "net:2:shared-tid-100",
        click_id: "click-net-b",
        revenue: 25,
        network_scope: "network:2",
      },
    ]);

    // 同 networkScope 不同 clickId 仍触发归因冲突
    await expect(
      writePostbackConversion(db, {
        ...original,
        conversionId: "shared-tid-100",
        clickId: "click-net-a-other",
        networkScope: "network:1",
      }),
    ).rejects.toThrow("attribution conflict");
  } finally {
    db.close();
  }
});
it("checks immutable attribution at batch execution time, not a racy pre-read", async () => {
  const db = await createTestD1();
  let pending: any[] = [];
  let complete: ((value: any) => void) | undefined;
  const delayed = {
    prepare: db.prepare,
    batch: (statements: any[]) => {
      pending = statements;
      return new Promise((resolve) => {
        complete = resolve;
      });
    },
  };
  const second = writePostbackConversion(delayed as any, { ...original, offerId: "other" });
  await writePostbackConversion(db, original);
  complete!(await db.batch(pending));
  await expect(second).rejects.toThrow("attribution conflict");
  expect((await db.prepare("SELECT offer_id FROM conversions").first()).offer_id).toBe("2");
});

it.each([writeConversion, writePostbackConversion])(
  "enqueues every missing target even when the first target already exists (%s)",
  async (write) => {
    const db = await createTestD1();
    try {
      // Simulate a restored outbox record whose conversion has not yet been restored.
      await db
        .prepare(
          "INSERT INTO postback_outbox (conversion_id,target_index,method,url,state) VALUES ('tid',0,'GET','https://partner.example/first','pending')",
        )
        .run();
      await write(db, original, [
        { url: "https://partner.example/first", method: "GET" },
        { url: "https://partner.example/second", method: "GET" },
        { url: "https://partner.example/third", method: "GET" },
      ]);
      expect(
        (await db.prepare("SELECT target_index FROM postback_outbox ORDER BY target_index").all()).results,
      ).toEqual([{ target_index: 0 }, { target_index: 1 }, { target_index: 2 }]);
    } finally {
      db.close();
    }
  },
);
