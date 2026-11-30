// handoff-ledger.test.mjs —— #606 交接幂等台账（hermetic：临时台账文件，无网络、无子进程）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, readFile, mkdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  parseArgs,
  readLedger,
  decisionFor,
  validHandoffArgs,
  runClaim,
  runClose,
  requireExternalAbsolute,
} from "./handoff-ledger.mjs";

const A = "a".repeat(64);
const B = "b".repeat(64);
const FP1 = "1".repeat(64);
const FP2 = "2".repeat(64);

function optionsFor(command, overrides = {}) {
  const base = {
    ledger: "/unused/ledger.jsonl",
    "handoff-id": "handoff-g1-001",
    "candidate-id": A,
    ...overrides,
  };
  return new Map(Object.entries(base).filter(([, v]) => v !== undefined));
}

async function fixture() {
  const dir = await mkdtemp(path.join(os.tmpdir(), "handoff-ledger-"));
  const ledger = path.join(dir, "ledger.jsonl");
  return { dir, ledger };
}

test("claim 首次 → new，写入 active 行", async () => {
  const { ledger } = await fixture();
  const result = await runClaim([], optionsFor("claim", { ledger }));
  assert.equal(result.decision, "new");
  assert.equal(result.exitCode, 0);
  const entries = await readLedger(ledger);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].status, "active");
  assert.equal(entries[0].candidateId, A);
});

test("同 ID 同候选再交接 → duplicate，不重复追加（不重复执行）", async () => {
  const { ledger } = await fixture();
  await runClaim([], optionsFor("claim", { ledger, fingerprint: FP1 }));
  const second = await runClaim(await readLedger(ledger), optionsFor("claim", { ledger, fingerprint: FP1 }));
  assert.equal(second.decision, "duplicate");
  assert.equal(second.exitCode, 0);
  assert.equal((await readLedger(ledger)).length, 1, "台账不得追加重复交接");
});

test("同 ID 异候选 → conflict / exit 1（拒收）", async () => {
  const { ledger } = await fixture();
  await runClaim([], optionsFor("claim", { ledger }));
  const conflict = await runClaim(await readLedger(ledger), optionsFor("claim", { ledger, "candidate-id": B }));
  assert.equal(conflict.decision, "conflict");
  assert.equal(conflict.exitCode, 1);
});

test("同 ID 同候选但指纹不同 → conflict / exit 1", async () => {
  const { ledger } = await fixture();
  await runClaim([], optionsFor("claim", { ledger, fingerprint: FP1 }));
  const conflict = await runClaim(await readLedger(ledger), optionsFor("claim", { ledger, fingerprint: FP2 }));
  assert.equal(conflict.decision, "conflict");
  assert.equal(conflict.exitCode, 1);
});

test("check 只读：不追加行", async () => {
  const { ledger } = await fixture();
  const first = decisionFor(null, "handoff-g1-001", A, undefined);
  assert.equal(first.decision, "new");
  const entries = await readLedger(ledger);
  assert.equal(entries.length, 0, "check/decisionFor 不得写台账");
});

test("close active→verified；重复 close 幂等；仅 active 可终态化", async () => {
  const { ledger } = await fixture();
  await runClaim([], optionsFor("claim", { ledger }));
  const entriesAfterClaim = await readLedger(ledger);
  const closed = await runClose(entriesAfterClaim, optionsFor("close", { ledger, status: "verified" }));
  assert.equal(closed.decision, "closed");
  assert.equal(closed.status, "verified");
  const again = await runClose(await readLedger(ledger), optionsFor("close", { ledger, status: "verified" }));
  assert.equal(again.decision, "already-closed");
  assert.equal(again.exitCode, 0);
  const conflict = await runClose(await readLedger(ledger), optionsFor("close", { ledger, status: "rejected" }));
  assert.equal(conflict.decision, "conflict");
  assert.equal(conflict.exitCode, 1);
});

test("close 终态与候选不匹配 → conflict", async () => {
  const { ledger } = await fixture();
  await runClaim([], optionsFor("claim", { ledger }));
  const conflict = await runClose(
    await readLedger(ledger),
    optionsFor("close", { ledger, "candidate-id": B, status: "verified" }),
  );
  assert.equal(conflict.decision, "conflict");
});

test("无效候选/手off-id → 校验失败 exit 1", () => {
  assert.ok(validHandoffArgs("handoff-g1-001", "not-hex", undefined));
  assert.ok(validHandoffArgs("bad id!", A, undefined));
  assert.equal(validHandoffArgs("handoff-g1-001", A, FP1), null);
});

test("参数缺失 → exit 2", () => {
  assert.throws(
    () => parseArgs(["claim"]),
    (e) => e.exitCode === 2,
  );
  assert.throws(
    () => parseArgs(["close", "--ledger", "x", "--handoff-id", "h", "--candidate-id", A]),
    (e) => e.exitCode === 2,
  );
});

test("损坏台账行 → fail closed（报错，不跳过）", async () => {
  const { dir } = await fixture();
  const ledger = path.join(dir, "bad.jsonl");
  const good = {
    schemaVersion: 1,
    handoffId: "handoff-g1-001",
    candidateId: A,
    status: "active",
    decision: "new",
    observedAt: "2026-11-30T00:00:00.000Z",
  };
  await writeFile(ledger, `${JSON.stringify(good)}\nnot-json\n`, "utf8");
  await assert.rejects(() => readLedger(ledger), /第 2 行/);
});

test("ledger 必须绝对路径且在 checkout 之外", async () => {
  const { dir, ledger } = await fixture();
  await assert.rejects(() => requireExternalAbsolute("relative.jsonl", dir), /绝对路径/);
  await writeFile(ledger, "", "utf8");
  const insideCheckout = path.join(dir, "checkout");
  await mkdir(insideCheckout);
  const inside = path.join(insideCheckout, "ledger.jsonl");
  await writeFile(inside, "", "utf8");
  await assert.rejects(() => requireExternalAbsolute(inside, insideCheckout), /之外/);
  assert.equal(await requireExternalAbsolute(ledger, insideCheckout), ledger);
});

test("空台账默认不存在 → claim new", async () => {
  const { dir } = await fixture();
  const ledger = path.join(dir, "nested", "ledger.jsonl");
  await mkdir(path.dirname(ledger), { recursive: true });
  // 空文件等价于无记录
  const result = await runClaim([], optionsFor("claim", { ledger }));
  assert.equal(result.decision, "new");
  const content = await readFile(ledger, "utf8");
  assert.match(content, /"handoffId":"handoff-g1-001"/);
});

test("close 缺合法 status → exit 2", async () => {
  const { ledger } = await fixture();
  await assert.rejects(
    () => runClose([], optionsFor("close", { ledger, status: "bogus" })),
    (e) => e.exitCode === 2,
  );
});

test("台账保留 run-id/thread-id（交接记录字段）", async () => {
  const { ledger } = await fixture();
  await runClaim([], optionsFor("claim", { ledger, "run-id": "run-9", "thread-id": "thread-9" }));
  const entries = await readLedger(ledger);
  assert.equal(entries[0].runId, "run-9");
  assert.equal(entries[0].threadId, "thread-9");
});
