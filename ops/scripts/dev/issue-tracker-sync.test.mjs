import assert from "node:assert/strict";
import { test } from "node:test";

import { GENERATED_MARKER, groupIssues, hasLabel, renderTracker } from "./issue-tracker-sync.mjs";

const issue = (number, title, labels, updatedAt = "2026-12-06T00:00:00Z") => ({
  number,
  title,
  updatedAt,
  labels: labels.map((name) => ({ name })),
});

test("hasLabel / groupIssues：按标签分桶，无优先级进 baseline", () => {
  const issues = [
    issue(1, "[p0] a", ["p0", "area/click-path"]),
    issue(2, "[p1] b", ["p1"]),
    issue(3, "[p2] c", ["p2"]),
    issue(4, "epic", ["epic", "source:review"]),
  ];
  assert.equal(hasLabel(issues[0], "p0"), true);
  const { buckets, unclassified } = groupIssues(issues);
  assert.deepEqual(
    buckets.get("p0").map((row) => row.number),
    [1],
  );
  assert.deepEqual(
    buckets.get("p1").map((row) => row.number),
    [2],
  );
  assert.deepEqual(
    buckets.get("p2").map((row) => row.number),
    [3],
  );
  assert.deepEqual(
    buckets.get("baseline").map((row) => row.number),
    [4],
  );
  assert.equal(unclassified.length, 0);
});

test("renderTracker：带生成标记、统计与转义管道符", () => {
  const md = renderTracker([issue(7, "标题 | 含管道", ["p1", "area/reports"])], {
    repo: "o/r",
    generatedAt: "2026-12-06T23:00:00.000Z",
  });
  assert.match(md, /generated:issue-tracker-sync/);
  assert.match(md, /开放 issue：\*\*1\*\*/);
  assert.match(md, /\| 7 \| 标题 \\\| 含管道 \| p1, area\/reports \| 2026-12-06 \|/);
  assert.equal(md.includes(GENERATED_MARKER), true);
});

test("renderTracker：空列表仍输出头部与约定", () => {
  const md = renderTracker([], { repo: "o/r", generatedAt: "2026-12-06T23:00:00.000Z" });
  assert.match(md, /开放 issue：\*\*0\*\*/);
  assert.match(md, /## 阅读约定/);
});
