import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openJournal } from "../ops/scripts/dev/shared-flow-stage.mjs";
import { runSharedFlowJourney } from "../ops/scripts/dev/shared-flow-stage-journey.mjs";

test.skip(process.env.FLOW_LOCAL_FIXTURE !== "1", "requires an isolated local fixture server");

test("Shared Flow stage journey runs with its journal on the isolated fixture", async ({ browser, baseURL }, info) => {
  test.setTimeout(240_000); // #1094：冷启动单进程 workerd 的加载余量
  const base = new URL(baseURL!);
  expect(base.origin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
  const runId = randomUUID();
  const root = mkdtempSync(join(tmpdir(), "shared-flow-journey-"));
  const journal = openJournal(root, { base: base.origin, runId });
  const started = performance.now();
  try {
    const checks = await runSharedFlowJourney({
      base: base.origin,
      runId,
      localFixture: true,
      username: "fixture-admin",
      password: "fixture-only-password",
      postbackKey: "local-fixture-postback-only",
      browser,
      journal,
    });
    expect(checks).toHaveLength(27);
    expect(checks).toContainEqual(expect.objectContaining({ name: "fixture-conversion-attribution" }));
    const events = readdirSync(join(root, runId));
    expect(events.filter((name) => name.endsWith(".pending.json")).sort()).toEqual(
      events
        .filter((name) => name.endsWith(".done.json"))
        .map((name) => name.replace(/\.done\.json$/, ".pending.json"))
        .sort(),
    );
    expect(events.filter((name) => name.endsWith(".done.json"))).toHaveLength(25);
  } catch (error) {
    journal.recordFailure(error, started);
    await info.attach("journey-failure", {
      path: join(root, runId, "run.failure.json"),
      contentType: "application/json",
    });
    throw error;
  } finally {
    journal.close();
    await info.attach("journal-location", { body: root, contentType: "text/plain" });
  }
});
