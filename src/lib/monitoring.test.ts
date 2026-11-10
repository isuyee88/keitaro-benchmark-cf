// monitoring.test.ts —— #106-S1 执行器：Target 解析 + 三条件求值 + last_result 落库。
// fetch 用全局桩（保存/恢复，沿 admin.test.ts #50 惯例）；DB 走真实 SQLite（createTestD1）。
import { describe, it, expect, beforeEach } from "vitest";
import { createTestD1 } from "./testing/sqlite-d1";
import { runMonitoringTask, type MonitoringTaskRow } from "./monitoring";

let DB: any;

async function seedTask(partial: Partial<MonitoringTaskRow>): Promise<MonitoringTaskRow> {
  const base = {
    flow_id: 1,
    target_type: "url" as const,
    target_value: "https://target.example/lp",
    condition_type: "url_is_down" as const,
    condition_value: null,
    action_type: "disable_flow" as const,
    action_value: null,
    interval_minutes: 15,
    state: "active" as const,
    ...partial,
  };
  const res = await DB.prepare(
    `INSERT INTO monitoring_tasks (flow_id, target_type, target_value, condition_type, condition_value,
       action_type, action_value, interval_minutes, state)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      base.flow_id,
      base.target_type,
      base.target_value,
      base.condition_type,
      base.condition_value,
      base.action_type,
      base.action_value,
      base.interval_minutes,
      base.state,
    )
    .run();
  return { id: Number(res.meta.last_row_id), last_run_at: null, last_result: null, ...base };
}

beforeEach(async () => {
  DB = await createTestD1();
  await DB.prepare("INSERT INTO flows (id, name, monitoring) VALUES (1, 'Monitored Flow', 1)").run();
});

const env = () => ({ DB }) as any;

function stubFetch(impl: (input: unknown) => Promise<Response>): { calls: unknown[]; restore: () => void } {
  const realFetch = globalThis.fetch;
  const calls: unknown[] = [];
  globalThis.fetch = (async (input: unknown) => {
    calls.push(input);
    return impl(input);
  }) as any;
  return { calls, restore: () => (globalThis.fetch = realFetch) };
}

describe("#106-S1 runMonitoringTask 条件求值", () => {
  it("url_is_down：fetch 异常、5xx 和已摘除的 404/410 满足条件；2xx 和其他 4xx 不满足", async () => {
    const t = await seedTask({});
    const s1 = stubFetch(() => Promise.reject(new Error("TimeoutError")));
    try {
      const r1 = await runMonitoringTask(env(), t);
      expect(r1.last_result).toBe("met:fetch-error");
    } finally {
      s1.restore();
    }
    const s2 = stubFetch(() => Promise.resolve(new Response("oops", { status: 503 })));
    try {
      expect((await runMonitoringTask(env(), t)).last_result).toBe("met:http-503");
    } finally {
      s2.restore();
    }
    const s3 = stubFetch(() => Promise.resolve(new Response("ok", { status: 200 })));
    try {
      expect((await runMonitoringTask(env(), t)).last_result).toBe("not_met:http-200");
    } finally {
      s3.restore();
    }
    for (const status of [403, 404, 410]) {
      const s4 = stubFetch(() => Promise.resolve(new Response("nope", { status })));
      try {
        const outcome = status === 403 ? "not_met" : "met";
        expect((await runMonitoringTask(env(), t)).last_result).toBe(`${outcome}:http-${status}`);
      } finally {
        s4.restore();
      }
    }
  });

  it("contains/not_contains：体含关键词 → met / 不含 → not_met（反向条件互逆）；fetch 异常 → error", async () => {
    const contains = await seedTask({ condition_type: "contains", condition_value: "healthy" });
    const notContains = await seedTask({ condition_type: "not_contains", condition_value: "blocked" });
    const ok = stubFetch(() => Promise.resolve(new Response("<html>all healthy here</html>", { status: 200 })));
    try {
      expect((await runMonitoringTask(env(), contains)).last_result).toBe("met:http-200:contains");
      expect((await runMonitoringTask(env(), notContains)).last_result).toBe("met:http-200:no-contains");
    } finally {
      ok.restore();
    }
    const noHit = stubFetch(() => Promise.resolve(new Response("<html>down?</html>", { status: 200 })));
    try {
      // 体既无 "healthy" 也无 "blocked"：contains 不成立 → not_met；not_contains 成立 → met。
      expect((await runMonitoringTask(env(), contains)).last_result).toBe("not_met:http-200:no-contains");
      expect((await runMonitoringTask(env(), notContains)).last_result).toBe("met:http-200:no-contains");
    } finally {
      noHit.restore();
    }
    const err = stubFetch(() => Promise.reject(new Error("fetch failed")));
    try {
      const r = await runMonitoringTask(env(), contains);
      expect(r.outcome).toBe("error");
      expect(r.last_result).toMatch(/^error:fetch-error:/);
    } finally {
      err.restore();
    }
  });

  it("always：纯触发恒 met 且不 fetch", async () => {
    const t = await seedTask({ condition_type: "always" });
    const s = stubFetch(() => Promise.resolve(new Response("x", { status: 200 })));
    try {
      const r = await runMonitoringTask(env(), t);
      expect(r.last_result).toBe("met:always");
      expect(s.calls).toHaveLength(0);
    } finally {
      s.restore();
    }
  });

  it("offer 目标运行时解析 offers.url（改 URL 即生效，不存快照）；对象缺失 → error:target-unresolved 不 fetch", async () => {
    await DB.prepare("INSERT INTO offers (name, url, payout) VALUES ('O', 'https://offer.example/lp', 1)").run();
    const offerRow = (await DB.prepare("SELECT id FROM offers LIMIT 1").first()) as { id: number };
    const offerId = String(offerRow.id);
    const t = await seedTask({ target_type: "offer", target_value: offerId });
    const s = stubFetch(() => Promise.resolve(new Response("ok", { status: 200 })));
    try {
      await runMonitoringTask(env(), t);
      expect(String(s.calls[0])).toBe("https://offer.example/lp");
    } finally {
      s.restore();
    }
    const ghost = await seedTask({ target_type: "offer", target_value: "999999" });
    const s2 = stubFetch(() => Promise.resolve(new Response("x", { status: 200 })));
    try {
      expect((await runMonitoringTask(env(), ghost)).last_result).toBe("error:target-unresolved");
      expect(s2.calls).toHaveLength(0);
    } finally {
      s2.restore();
    }
  });

  it("last_run_at/last_result 落库（同一任务可重复执行覆盖）", async () => {
    const t = await seedTask({});
    const s = stubFetch(() => Promise.resolve(new Response("ok", { status: 200 })));
    try {
      await runMonitoringTask(env(), t);
      await runMonitoringTask(env(), t);
      const row = (await DB.prepare("SELECT last_run_at, last_result FROM monitoring_tasks WHERE id = ?")
        .bind(t.id)
        .first()) as { last_run_at: string; last_result: string };
      expect(row?.last_result).toBe("not_met:http-200");
      expect(row?.last_run_at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    } finally {
      s.restore();
    }
  });
});
