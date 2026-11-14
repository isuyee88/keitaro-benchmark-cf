import { DurableObject } from "cloudflare:workers";
import { LIMITS, parseRun, type QaRun, type ReceiverCase } from "./contract";

type Result = { ok: false; status: number; code: string } | { ok: true; sequence: number; receiver?: ReceiverCase };
type RunRow = {
  run: string;
  manifest_hash: string;
  manifest_json: string;
  created_at: number;
  expires_at: number;
  event_count: number;
};
type CaseRow = { config_json: string; event_count: number };

/** A deliberately single bounded journal for this finite acceptance service, never tenant traffic. */
export class LandingQaJournal extends DurableObject<LandingQaEnv> {
  constructor(ctx: DurableObjectState, env: LandingQaEnv) {
    super(ctx, env);
    ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS qa_runs (
      run TEXT PRIMARY KEY, manifest_hash TEXT NOT NULL, manifest_json TEXT NOT NULL,
      created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, event_count INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS qa_cases (
      run TEXT NOT NULL, case_id TEXT NOT NULL, config_json TEXT NOT NULL, event_count INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (run, case_id)
    );
    CREATE TABLE IF NOT EXISTS qa_events (
      sequence INTEGER PRIMARY KEY AUTOINCREMENT, run TEXT NOT NULL, case_id TEXT NOT NULL,
      kind TEXT NOT NULL, observed_at INTEGER NOT NULL, facts_json TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS qa_events_run ON qa_events (run, sequence);
    CREATE TABLE IF NOT EXISTS qa_budget (id INTEGER PRIMARY KEY CHECK (id=1), event_count INTEGER NOT NULL);
    INSERT OR IGNORE INTO qa_budget (id, event_count) VALUES (1,0);`);
  }

  async createRun(input: QaRun, hash: string, now: number) {
    const run = parseRun(input);
    return this.ctx.storage.transactionSync(() => {
      const existing = this.ctx.storage.sql.exec<RunRow>("SELECT * FROM qa_runs WHERE run=?", run.run).toArray()[0];
      if (existing)
        return existing.manifest_hash === hash
          ? { ok: true as const, created: false, expiresAt: existing.expires_at }
          : { ok: false as const, status: 409, code: "run_conflict" };
      const count = this.ctx.storage.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM qa_runs").one().n;
      if (count >= LIMITS.runs) return { ok: false as const, status: 507, code: "run_capacity" };
      const expiresAt = now + run.ttlSeconds * 1000;
      this.ctx.storage.sql.exec(
        "INSERT INTO qa_runs (run,manifest_hash,manifest_json,created_at,expires_at) VALUES (?,?,?,?,?)",
        run.run,
        hash,
        JSON.stringify(run),
        now,
        expiresAt,
      );
      for (const item of run.cases)
        this.ctx.storage.sql.exec(
          "INSERT INTO qa_cases (run,case_id,config_json) VALUES (?,?,?)",
          run.run,
          item.id,
          JSON.stringify(item),
        );
      return { ok: true as const, created: true, expiresAt };
    });
  }

  async readRun(run: string) {
    const row = this.ctx.storage.sql.exec<RunRow>("SELECT * FROM qa_runs WHERE run=?", run).toArray()[0];
    if (!row) return null;
    const events = this.ctx.storage.sql
      .exec<{ sequence: number; case_id: string; kind: string; observed_at: number; facts_json: string }>(
        "SELECT sequence,case_id,kind,observed_at,facts_json FROM qa_events WHERE run=? ORDER BY sequence LIMIT ?",
        run,
        LIMITS.eventsPerRun,
      )
      .toArray()
      .map((event) => ({
        sequence: event.sequence,
        caseId: event.case_id,
        kind: event.kind,
        observedAt: event.observed_at,
        facts: JSON.parse(event.facts_json) as Record<string, string | boolean>,
      }));
    return {
      manifest: JSON.parse(row.manifest_json) as QaRun,
      manifestHash: row.manifest_hash,
      createdAt: row.created_at,
      expiresAt: row.expires_at,
      eventCount: row.event_count,
      events,
    };
  }

  async record(
    run: string,
    caseId: string,
    kind: "lp" | "offer" | "receive",
    facts: Record<string, string | boolean>,
    now: number,
    method?: string,
  ): Promise<Result> {
    const serialized = JSON.stringify(facts);
    if (new TextEncoder().encode(serialized).byteLength > LIMITS.eventBytes)
      return { ok: false, status: 413, code: "event_too_large" };
    return this.ctx.storage.transactionSync((): Result => {
      const active = this.ctx.storage.sql.exec<RunRow>("SELECT * FROM qa_runs WHERE run=?", run).toArray()[0];
      if (!active) return { ok: false, status: 404, code: "run_not_found" };
      if (active.expires_at <= now) return { ok: false, status: 410, code: "run_expired" };
      const row = this.ctx.storage.sql
        .exec<CaseRow>("SELECT config_json,event_count FROM qa_cases WHERE run=? AND case_id=?", run, caseId)
        .toArray()[0];
      if (!row) return { ok: false, status: 404, code: "case_not_found" };
      const receiver = (JSON.parse(row.config_json) as { receiver?: ReceiverCase }).receiver;
      if (kind === "receive" && !receiver) return { ok: false, status: 404, code: "receiver_not_registered" };
      if (kind === "receive" && receiver?.method !== method) return { ok: false, status: 405, code: "receiver_method" };
      const total = this.ctx.storage.sql
        .exec<{ event_count: number }>("SELECT event_count FROM qa_budget WHERE id=1")
        .one().event_count;
      if (
        row.event_count >= LIMITS.eventsPerCase ||
        active.event_count >= LIMITS.eventsPerRun ||
        total >= LIMITS.eventsTotal
      ) {
        return { ok: false, status: 429, code: "event_capacity" };
      }
      const storedFacts = kind === "receive" ? { ...facts, scope: receiver!.scope, outcome: receiver!.outcome } : facts;
      const event = this.ctx.storage.sql
        .exec<{ sequence: number }>(
          "INSERT INTO qa_events (run,case_id,kind,observed_at,facts_json) VALUES (?,?,?,?,?) RETURNING sequence",
          run,
          caseId,
          kind,
          now,
          JSON.stringify(storedFacts),
        )
        .one();
      this.ctx.storage.sql.exec("UPDATE qa_cases SET event_count=event_count+1 WHERE run=? AND case_id=?", run, caseId);
      this.ctx.storage.sql.exec("UPDATE qa_runs SET event_count=event_count+1 WHERE run=?", run);
      this.ctx.storage.sql.exec("UPDATE qa_budget SET event_count=event_count+1 WHERE id=1");
      return { ok: true, sequence: event.sequence, ...(kind === "receive" ? { receiver } : {}) };
    });
  }
}
