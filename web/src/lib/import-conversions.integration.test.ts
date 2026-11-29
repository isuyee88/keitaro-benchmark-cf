import { afterEach, describe, expect, it, vi } from "vitest";

import { importConversions } from "../../../src/lib/import-conversions";
import { createTestD1 } from "../../../src/lib/testing/sqlite-d1";
import {
  ImportAbortedError,
  advanceRun,
  buildPending,
  createImportRun,
  errorsToCsv,
  importAll,
  importFingerprint,
  isValidImportReceipt,
  summarizeRun,
  toImportRows,
  validateRows,
  type ImportInput,
  type ImportMapping,
} from "./import-conversions";

const makeRows = (count: number) =>
  toImportRows(
    Array.from({ length: count }, (_, i) => [`conversion-${i + 1}`, `click-${i + 1}`]),
    {
      conversionId: 0,
      clickId: 1,
    },
  );

describe("whole-file import validation against the real import service", () => {
  afterEach(() => vi.unstubAllGlobals());

  function bridge(db: Awaited<ReturnType<typeof createTestD1>>) {
    const sizes: number[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        const { rows, dryRun } = JSON.parse(String(init.body));
        sizes.push(rows.length);
        const result = await importConversions(db, rows, dryRun);
        return Response.json({ ok: true, ...result });
      }),
    );
    return sizes;
  }

  it.each([
    [1, 200],
    [1, 201],
    [200, 201],
    [201, 401],
  ])("preserves duplicate rows %i/%i and exports the original row", async (first, duplicate) => {
    const db = await createTestD1();
    try {
      const sizes = bridge(db);
      const rows = makeRows(duplicate);
      rows[duplicate - 1] = { ...rows[duplicate - 1], conversionId: rows[first - 1].conversionId };
      const local = validateRows(rows);
      const result = await importAll(rows, true);
      expect(result).toMatchObject({ total: duplicate, valid: duplicate - 1, failed: 1, inserted: 0 });
      expect(result.errors).toEqual(local);
      expect(errorsToCsv(result.errors)).toContain(`\n${duplicate},conversion-${first},conversionId,`);
      expect(sizes.every((size) => size <= 200)).toBe(true);
      expect(db.raw.prepare("SELECT COUNT(*) AS n FROM conversions").get()).toMatchObject({ n: 0 });
      expect(db.raw.prepare("SELECT COUNT(*) AS n FROM postback_outbox").get()).toMatchObject({ n: 0 });
    } finally {
      db.close();
    }
  });

  it.each(["campaignId", "offerId", "flowId", "landingId", "sourceId"] as const)(
    "does not reserve a duplicate ID after invalid %s",
    async (field) => {
      const db = await createTestD1();
      try {
        bridge(db);
        const rows = makeRows(201);
        rows[0] = { ...rows[0], [field]: "x".repeat(129) };
        rows[200] = { ...rows[200], conversionId: rows[0].conversionId };
        expect(validateRows(rows)).toEqual([expect.objectContaining({ row: 1, field })]);
        const result = await importAll(rows, true);
        expect(result).toMatchObject({ total: 201, valid: 200, failed: 1 });
        expect(result.errors).toEqual(validateRows(rows));
      } finally {
        db.close();
      }
    },
  );

  it.each([200, 201, 401])("validates %i normal rows without writes", async (count) => {
    const db = await createTestD1();
    try {
      bridge(db);
      expect(await importAll(makeRows(count), true)).toMatchObject({ total: count, valid: count, failed: 0 });
      expect(db.raw.prepare("SELECT COUNT(*) AS n FROM conversions").get()).toMatchObject({ n: 0 });
    } finally {
      db.close();
    }
  });

  it("rejects an existing transaction ID attributed to a different click", async () => {
    const db = await createTestD1();
    try {
      bridge(db);
      const rows = makeRows(2);
      expect(await importAll([rows[0]], false)).toMatchObject({ inserted: 1, failed: 0 });
      expect(await importAll([{ ...rows[1], conversionId: rows[0].conversionId }], false)).toMatchObject({
        inserted: 0,
        skipped: 0,
        failed: 1,
      });
      expect(db.raw.prepare("SELECT click_id FROM conversions").get()).toMatchObject({ click_id: rows[0].clickId });
    } finally {
      db.close();
    }
  });

  it("keeps actual cross-chunk duplicates and existing IDs as skipped", async () => {
    const db = await createTestD1();
    try {
      bridge(db);
      const rows = makeRows(201);
      rows[200] = { ...rows[0] };
      expect(await importAll(rows, false)).toMatchObject({ inserted: 200, skipped: 1, failed: 0 });
      expect(await importAll(rows, false)).toMatchObject({ inserted: 0, skipped: 201, failed: 0 });
      expect(await importAll(makeRows(200), true)).toMatchObject({ valid: 200, skipped: 200, failed: 0 });
    } finally {
      db.close();
    }
  });
});

// ---------------------------------------------------------------------------
// #616 中断恢复：同实例按片保存已确认回执 + 原源行号；显式从第一个未知片续传。
// 用真实 importConversions（migration SQLite）承载服务端幂等，注入写前故障 /
// 提交丢回执 / 部分提交来复现原票第二片中断，最终 400 facts / 4 outbox。
// ---------------------------------------------------------------------------

const TARGET_ROWS = new Set([1, 201, 235, 401]);

function fixture401(): { rows: ImportInput[] } {
  const data = Array.from({ length: 401 }, (_, i) => [
    `i616-${i + 1}`,
    `click-${i + 1}`,
    "sale",
    i === 17 ? "bad" : "11",
    "USD",
    TARGET_ROWS.has(i + 1) ? "901" : "",
  ]);
  const mapping: ImportMapping = { conversionId: 0, clickId: 1, status: 2, revenue: 3, currency: 4, campaignId: 5 };
  return { rows: toImportRows(data, mapping) };
}

async function makeImportDb() {
  const db = await createTestD1();
  db.raw
    .prepare("INSERT INTO campaigns (id, name, s2s_postbacks) VALUES (?, ?, ?)")
    .run(
      901,
      "Fixture only",
      JSON.stringify([
        { name: "sale", value: "https://partner.example/pb?tid={conversion_id}", method: "GET", statuses: ["sale"] },
      ]),
    );
  const send: (rows: ImportInput[]) => Promise<any> = async (rows) => {
    const result = await importConversions(db, rows, false);
    return { dryRun: false, ...result };
  };
  return { db, send };
}

describe("#616 conversion-import resume", () => {
  it("importFingerprint is stable for identical file+mapping and changes with content or mapping", () => {
    const file = {
      headers: ["conversion_id", "click_id"],
      data: [
        ["a", "k"],
        ["b", "k"],
      ],
    };
    const mapping: ImportMapping = { conversionId: 0, clickId: 1 };
    const f = importFingerprint(file, mapping);
    expect(f).toBe(importFingerprint(file, mapping));
    expect(importFingerprint(file, { ...mapping, clickId: 2 })).not.toBe(f);
    expect(
      importFingerprint(
        {
          ...file,
          data: [
            ["a", "k"],
            ["b", "x"],
          ],
        },
        mapping,
      ),
    ).not.toBe(f);
  });

  it("buildPending keeps every row for a real import and only locally-valid rows for dry-run", () => {
    const rows = toImportRows(
      [
        ["c1", "k1"],
        ["", "k2"],
        ["c3", "k3"],
      ],
      { conversionId: 0, clickId: 1 },
    );
    expect(buildPending(rows, false).map((p) => p.fileRow)).toEqual([1, 2, 3]);
    expect(buildPending(rows, true).map((p) => p.fileRow)).toEqual([1, 3]);
  });

  it("advanceRun returns immediately on an already-running run (page owns the synchronous lock)", async () => {
    const rows = toImportRows(
      [
        ["a", "k"],
        ["b", "k"],
        ["c", "k"],
      ],
      { conversionId: 0, clickId: 1 },
    );
    const base = createImportRun({ rows, dryRun: false, fileName: "x.csv", fingerprint: "fp-single", generation: 1 });
    const runningRun: any = { ...base, running: true };
    const sendSpy = vi.fn();
    const result = await advanceRun(runningRun, { send: sendSpy });
    expect(result).toBe(runningRun);
    expect(sendSpy).not.toHaveBeenCalled();
  });

  it("isValidImportReceipt rejects partial/inconsistent or damaged 2xx receipts", () => {
    const rec = (extra: Record<string, unknown>): any => ({
      dryRun: false,
      total: 200,
      valid: 200,
      errors: [],
      ...extra,
    });
    const ok = rec({ inserted: 199, skipped: 0, failed: 1, errors: [{ row: 18, conversionId: "c", message: "bad" }] });
    expect(isValidImportReceipt(ok, 200)).toBe(true);
    // 共享契约：缺失/超长 conversionId 规范化为空字符串，是合法错误值。
    const blankId = rec({
      inserted: 199,
      skipped: 0,
      failed: 1,
      errors: [{ row: 18, conversionId: "", message: "bad" }],
    });
    expect(isValidImportReceipt(blankId, 200)).toBe(true);
    // 200 行只确认 1 行 → 其余行未记账。
    expect(isValidImportReceipt(rec({ inserted: 1, skipped: 0, failed: 0, errors: [] }), 200)).toBe(false);
    // 错误 row 越界（> 片长）。
    const badRow = rec({
      inserted: 199,
      skipped: 0,
      failed: 1,
      errors: [{ row: 201, conversionId: "c", message: "bad" }],
    });
    expect(isValidImportReceipt(badRow, 200)).toBe(false);
    // 错误 row 重复 → 损坏清单（一条失败被另一条掩盖）。
    const dupRow = rec({
      inserted: 198,
      skipped: 0,
      failed: 2,
      errors: [
        { row: 1, conversionId: "a", message: "bad" },
        { row: 1, conversionId: "b", message: "bad" },
      ],
    });
    expect(isValidImportReceipt(dupRow, 200)).toBe(false);
    // 缺必填 message；缺失（非对象字段）或非字符串 conversionId 均为坏回执。
    expect(
      isValidImportReceipt(
        rec({ inserted: 199, skipped: 0, failed: 1, errors: [{ row: 18, conversionId: "c" }] }),
        200,
      ),
    ).toBe(false);
    expect(
      isValidImportReceipt(rec({ inserted: 199, skipped: 0, failed: 1, errors: [{ row: 18, message: "bad" }] }), 200),
    ).toBe(false);
    expect(
      isValidImportReceipt(
        rec({ inserted: 199, skipped: 0, failed: 1, errors: [{ row: 18, conversionId: 7, message: "bad" }] }),
        200,
      ),
    ).toBe(false);
    // total 与片长不一致。
    expect(isValidImportReceipt(rec({ inserted: 200, skipped: 0, failed: 0, errors: [] }), 401)).toBe(false);
    // 非导入回执 / 非整数计数。
    const dryR = { dryRun: true, total: 200, valid: 200, inserted: 200, skipped: 0, failed: 0, errors: [] };
    expect(isValidImportReceipt(dryR, 200)).toBe(false);
    expect(isValidImportReceipt(rec({ inserted: 199.5, skipped: 0, failed: 0, errors: [] }), 200)).toBe(false);
    expect(isValidImportReceipt(rec({ inserted: 199, skipped: 1, failed: 0, errors: [] }), 200)).toBe(true);
  });

  it("a short 2xx receipt keeps that chunk unknown and stops (no confirm of dropped rows)", async () => {
    const rows = Array.from({ length: 201 }, (_, i) => ({
      conversionId: `c${i}`,
      clickId: `k${i}`,
      status: "",
      revenue: "",
      payout: "",
      cost: "",
      currency: "",
      campaignId: "",
      offerId: "",
      flowId: "",
      landingId: "",
      sourceId: "",
      isUnique: "",
    })) as ImportInput[];
    const run = createImportRun({ rows, dryRun: false, fileName: "x.csv", fingerprint: "fp-short", generation: 1 });
    const badReceipt = { dryRun: false, total: 201, valid: 201, inserted: 1, skipped: 0, failed: 0, errors: [] };
    let sendCalls = 0;
    const next = await advanceRun(run, {
      send: async () => {
        sendCalls++;
        return badReceipt as any;
      },
    });
    // 首片回执只确认 1/200 → 保持 unknown，不确认丢行，且不再请求后续片。
    expect(sendCalls).toBe(1);
    expect(next.chunks[0]).toEqual({ kind: "unknown" });
    expect(summarizeRun(next)).toMatchObject({
      confirmedInserted: 0,
      unknownRows: 200,
      unsentRows: 1,
      completed: false,
    });
    expect(next.interruptedReason).toMatch(/invalid or partial/i);
    expect(next.running).toBe(false);
  });

  it("cancel leaves the in-flight chunk unknown and later chunks unsent", async () => {
    const { db, send } = await makeImportDb();
    const { rows } = fixture401();
    try {
      let run = createImportRun({ rows, dryRun: false, fileName: "x.csv", fingerprint: "fp-cancel", generation: 1 });
      expect(run.chunks).toHaveLength(3);
      const controller = new AbortController();
      const gated: (rows: ImportInput[], signal?: AbortSignal) => Promise<any> = (_chunk, signal) =>
        new Promise((_resolve, reject) => {
          if (signal?.aborted) return reject(new DOMException("aborted", "AbortError"));
          signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")), { once: true });
        });
      const p1 = advanceRun(run, { send: gated, signal: controller.signal });
      controller.abort();
      run = await p1;
      expect(run.chunks[0]).toEqual({ kind: "unknown" });
      expect(run.chunks[1]).toEqual({ kind: "unsent" });
      expect(run.chunks[2]).toEqual({ kind: "unsent" });
      expect(run.running).toBe(false);
    } finally {
      db.close();
    }
  });

  it("file/mapping change invalidates resume: advanceRun throws ImportAbortedError and keeps old confirmed state", async () => {
    const { db, send } = await makeImportDb();
    const { rows } = fixture401();
    await importConversions(db, [rows[234]], false); // file row 235 pre-exists
    try {
      let run = createImportRun({ rows, dryRun: false, fileName: "a.csv", fingerprint: "fp-change", generation: 1 });
      let call = 0;
      const pause: (rows: ImportInput[]) => Promise<any> = async (chunk) => {
        call++;
        if (call === 2) throw new Error("paused after first chunk");
        return send(chunk);
      };
      run = await advanceRun(run, { send: pause });
      expect(summarizeRun(run)).toMatchObject({ confirmedInserted: 199, unknownRows: 200, unsentRows: 1 });
      // 用代数失效模拟用户改了映射（即使指纹回退，gen 已前进）→ 续传中止，旧确认保持不变。
      await expect(advanceRun(run, { send: pause, isStale: () => true })).rejects.toBeInstanceOf(ImportAbortedError);
      expect(run.running).toBe(false);
      expect(summarizeRun(run)).toMatchObject({ confirmedInserted: 199, unknownRows: 200, unsentRows: 1 });
    } finally {
      db.close();
    }
  });

  it("pre-commit fault: first chunk confirmed (error row 18), second unknown, third unsent; resume replays only unknown+unsent", async () => {
    const { db, send } = await makeImportDb();
    const { rows } = fixture401();
    await importConversions(db, [rows[234]], false); // file row 235 pre-exists
    try {
      let run = createImportRun({
        rows,
        dryRun: false,
        fileName: "e2e-616.csv",
        fingerprint: "fp-precommit",
        generation: 1,
      });
      // 夹具用「第二片首个 tid + 一次性触发」注入写前故障，重放/末片不再误触发。
      const sentFirst: string[] = [];
      let chunk2Fired = false;
      const preCommit: (rows: ImportInput[]) => Promise<any> = async (chunk) => {
        sentFirst.push(chunk[0].conversionId);
        if (chunk[0].conversionId === "i616-201" && !chunk2Fired) {
          chunk2Fired = true;
          throw new Error("write-path down before commit"); // nothing committed server-side
        }
        return send(chunk);
      };
      run = await advanceRun(run, { send: preCommit });
      expect((run.chunks[0] as any).tally).toMatchObject({ inserted: 199, skipped: 0, failed: 1 });
      expect(run.chunks[1]).toEqual({ kind: "unknown" });
      expect(run.chunks[2]).toEqual({ kind: "unsent" });
      expect(sentFirst).toEqual(["i616-1", "i616-201"]);
      expect(summarizeRun(run)).toMatchObject({
        confirmedInserted: 199,
        confirmedFailed: 1,
        unknownRows: 200,
        unsentRows: 1,
        completed: false,
      });
      // error must be attributed to original file row 18
      expect(run.confirmedErrors).toEqual([expect.objectContaining({ row: 18, conversionId: "i616-18" })]);

      // resume: one extra send for chunk2 then chunk3; confirmed chunk1 is NOT re-sent
      run = await advanceRun(run, { send: preCommit });
      expect(sentFirst.slice(2)).toEqual(["i616-201", "i616-401"]);
      expect(sentFirst.filter((id) => id === "i616-1")).toHaveLength(1);
      expect(summarizeRun(run)).toMatchObject({
        confirmedInserted: 399,
        confirmedSkipped: 0,
        replaySkipped: 1, // chunk2 重放回执中的 skipped（file row 235 重放时已有/重复）
        confirmedFailed: 1,
        unknownRows: 0,
        unsentRows: 0,
        completed: true,
      });
      expect(db.raw.prepare("SELECT COUNT(*) AS n FROM conversions").get().n).toBe(400);
      expect(db.raw.prepare("SELECT COUNT(*) AS n FROM postback_outbox").get().n).toBe(4);
      expect(db.raw.prepare("SELECT COUNT(*) AS n FROM conversions WHERE conversion_id = ?").get("i616-18").n).toBe(0);
    } finally {
      db.close();
    }
  });

  it("post-commit loss: second chunk committed but response dropped stays unknown; replay reports skipped at replay time", async () => {
    const { db, send } = await makeImportDb();
    const { rows } = fixture401();
    await importConversions(db, [rows[234]], false); // file row 235 pre-exists
    try {
      let run = createImportRun({
        rows,
        dryRun: false,
        fileName: "e2e-616.csv",
        fingerprint: "fp-postcommit",
        generation: 1,
      });
      const sentFirst: string[] = [];
      let chunk2Fired = false;
      const dropReceipt: (rows: ImportInput[]) => Promise<any> = async (chunk) => {
        sentFirst.push(chunk[0].conversionId);
        if (chunk[0].conversionId === "i616-201" && !chunk2Fired) {
          chunk2Fired = true;
          const committed = await send(chunk);
          expect(committed.inserted).toBe(199);
          throw new Error("receipt lost after commit");
        }
        return send(chunk);
      };
      run = await advanceRun(run, { send: dropReceipt });
      expect(summarizeRun(run)).toMatchObject({ confirmedInserted: 199, unknownRows: 200, unsentRows: 1 });
      run = await advanceRun(run, { send: dropReceipt });
      expect(sentFirst.slice(2)).toEqual(["i616-201", "i616-401"]);
      expect(summarizeRun(run)).toMatchObject({
        confirmedInserted: 200, // chunk3 only; chunk2 now existed at replay
        confirmedSkipped: 0,
        replaySkipped: 200, // 整片第二片重放回执均为 skipped
        confirmedFailed: 1,
        completed: true,
      });
      expect(db.raw.prepare("SELECT COUNT(*) AS n FROM conversions").get().n).toBe(400);
      expect(db.raw.prepare("SELECT COUNT(*) AS n FROM postback_outbox").get().n).toBe(4);
    } finally {
      db.close();
    }
  });

  it("partial second commit: ten rows persist, replay skips those and inserts the rest", async () => {
    const { db, send } = await makeImportDb();
    const { rows } = fixture401();
    await importConversions(db, [rows[234]], false); // file row 235 pre-exists
    try {
      let run = createImportRun({
        rows,
        dryRun: false,
        fileName: "e2e-616.csv",
        fingerprint: "fp-partial",
        generation: 1,
      });
      const sentFirst: string[] = [];
      let chunk2Fired = false;
      const partial: (rows: ImportInput[]) => Promise<any> = async (chunk) => {
        sentFirst.push(chunk[0].conversionId);
        if (chunk[0].conversionId === "i616-201" && !chunk2Fired) {
          chunk2Fired = true;
          await send(chunk.slice(0, 10)); // first ten rows commit, then the receipt is lost
          throw new Error("receipt lost after partial commit");
        }
        return send(chunk);
      };
      run = await advanceRun(run, { send: partial });
      expect(summarizeRun(run)).toMatchObject({ confirmedInserted: 199, unknownRows: 200, unsentRows: 1 });
      run = await advanceRun(run, { send: partial });
      expect(sentFirst.slice(2)).toEqual(["i616-201", "i616-401"]);
      expect(summarizeRun(run)).toMatchObject({
        confirmedInserted: 389, // 199 + 189 (chunk2 replay) + 1 (chunk3)
        confirmedSkipped: 0,
        replaySkipped: 11, // 10 重放时已有 + file row 235
        confirmedFailed: 1,
        completed: true,
      });
      expect(db.raw.prepare("SELECT COUNT(*) AS n FROM conversions").get().n).toBe(400);
      expect(db.raw.prepare("SELECT COUNT(*) AS n FROM postback_outbox").get().n).toBe(4);
    } finally {
      db.close();
    }
  });

  it("first-chunk post-commit loss: replay skipped is isolated even though Continue starts at index 0", async () => {
    const { db, send } = await makeImportDb();
    const { rows } = fixture401();
    await importConversions(db, [rows[234]], false); // file row 235 pre-exists
    try {
      let run = createImportRun({
        rows,
        dryRun: false,
        fileName: "e2e-616.csv",
        fingerprint: "fp-firstloss",
        generation: 1,
      });
      const sentFirst: string[] = [];
      let firstFired = false;
      const dropFirst: (rows: ImportInput[]) => Promise<any> = async (chunk) => {
        sentFirst.push(chunk[0].conversionId);
        if (chunk[0].conversionId === "i616-1" && !firstFired) {
          firstFired = true;
          const committed = await send(chunk); // first chunk commits, then the receipt is dropped
          expect(committed.inserted).toBe(199); // row 18 invalid
          throw new Error("receipt lost after first-request commit");
        }
        return send(chunk);
      };
      run = await advanceRun(run, { send: dropFirst });
      expect(sentFirst).toEqual(["i616-1"]);
      expect(run.chunks[0]).toEqual({ kind: "unknown" });
      expect(summarizeRun(run)).toMatchObject({ confirmedInserted: 0, unknownRows: 200, unsentRows: 201 });
      // Continue 从 index 0 开始（startIdx=0），但该片发片前是 unknown → 记为重放片。
      run = await advanceRun(run, { send: dropFirst });
      expect(sentFirst.slice(1)).toEqual(["i616-1", "i616-201", "i616-401"]);
      expect(summarizeRun(run)).toMatchObject({
        confirmedInserted: 200, // chunk1(199) + chunk3(1)，chunk0 重放不计数
        confirmedSkipped: 1, // chunk1 首次发送命中 file row 235
        replaySkipped: 199, // chunk0 重放回执全部为已有
        confirmedFailed: 1, // row 18 在重放回执中再次报错
        completed: true,
      });
      expect(db.raw.prepare("SELECT COUNT(*) AS n FROM conversions").get().n).toBe(400);
      expect(db.raw.prepare("SELECT COUNT(*) AS n FROM postback_outbox").get().n).toBe(4);
      expect(db.raw.prepare("SELECT COUNT(*) AS n FROM conversions WHERE conversion_id = ?").get("i616-18").n).toBe(0);
    } finally {
      db.close();
    }
  });

  it.each([
    ["blank conversionId", ""],
    ["over-long conversionId", "x".repeat(129)],
  ])(
    "real server emits an empty conversionId error; first chunk stays confirmed and tail still imports (%s)",
    async (_label, badId) => {
      const { db, send } = await makeImportDb();
      try {
        // 201 行：文件第 19 行（索引 18）为空/超长 conversionId；共享校验规范化为 ""。
        const data = Array.from({ length: 201 }, (_, i) => [`b-${i + 1}`, `click-${i + 1}`]);
        data[18][0] = badId;
        const rows = toImportRows(data, { conversionId: 0, clickId: 1 });
        let run = createImportRun({
          rows,
          dryRun: false,
          fileName: "blank.csv",
          fingerprint: "fp-blank",
          generation: 1,
        });
        const sentFirst: string[] = [];
        const track: (rows: ImportInput[]) => Promise<any> = async (chunk) => {
          sentFirst.push(chunk[0].conversionId);
          return send(chunk);
        };
        run = await advanceRun(run, { send: track });
        // 首片已确认（199 插入 + 1 失败，错误源行为文件第 19 行）；尾片照常发送。
        expect(run.chunks[0]).toMatchObject({ kind: "confirmed" });
        expect((run.chunks[0] as any).tally).toMatchObject({ inserted: 199, failed: 1 });
        expect(run.confirmedErrors).toEqual([
          expect.objectContaining({ row: 19, conversionId: "", field: "conversionId" }),
        ]);
        expect(summarizeRun(run)).toMatchObject({
          confirmedInserted: 200,
          confirmedFailed: 1,
          confirmedSkipped: 0,
          unknownRows: 0,
          unsentRows: 0,
          completed: true,
        });
        expect(sentFirst).toEqual(["b-1", "b-201"]); // 尾片继续
        // 错误 CSV 含该行（空 conversionId 由服务器规范化而来，且 row 还原到全文件行号 19）。
        expect(errorsToCsv(run.confirmedErrors)).toContain(`\n19,,conversionId,`);
        expect(db.raw.prepare("SELECT COUNT(*) AS n FROM conversions").get().n).toBe(200);
      } finally {
        db.close();
      }
    },
  );
});
