// bulk-group.test.ts —— #538 C06/C07 批量分组共享逻辑：
// 200 分片、代次失效（旧请求 success/error/finally 不得回填）、中断三分（确认/未知/未尝试）、
// 失败原因脱敏、未知项只读对账分类。全部为纯函数/注入式，不触碰 DOM。
import { describe, expect, it, vi } from "vitest";

import type { BulkGroupResult } from "./entities";
import {
  BULK_PAGE_SIZE,
  classifyReconciled,
  makeSelectionEpoch,
  maskBulkReason,
  runBulkGroupAssignment,
} from "./bulk-group";

const ok = (updated: number, failed: BulkGroupResult["failed"] = []): BulkGroupResult => ({ updated, failed });

describe("#538 runBulkGroupAssignment 分片与中断分类", () => {
  it("全部成功：只累加确认结果，无 unknown/untried，scopeIntact=true", async () => {
    const ids = ["a", "b", "c"];
    const assign = vi.fn(async (chunk: string[]) => ok(chunk.length));
    const outcome = await runBulkGroupAssignment({
      ids,
      epoch: 0,
      isCurrent: () => true,
      assign,
      pageSize: 2,
    });
    expect(assign).toHaveBeenCalledTimes(2);
    expect(outcome.updated).toBe(3);
    expect(outcome.confirmedFailed).toEqual([]);
    expect(outcome.unknown).toEqual([]);
    expect(outcome.untried).toEqual([]);
    expect(outcome.confirmedSuccess).toEqual(["a", "b", "c"]);
    expect(outcome.scopeIntact).toBe(true);
    expect(outcome.error).toBeUndefined();
  });

  it("服务端确认部分失败：保留失败 ID 与原因，成功不重复提交", async () => {
    const assign = vi
      .fn()
      .mockResolvedValueOnce(ok(1, [{ id: "b", reason: "not found" }]))
      .mockResolvedValueOnce(ok(2));
    const outcome = await runBulkGroupAssignment({
      ids: ["a", "b", "c", "d"],
      epoch: 0,
      isCurrent: () => true,
      assign,
      pageSize: 2,
    });
    expect(outcome.updated).toBe(3);
    expect(outcome.confirmedFailed).toEqual([{ id: "b", reason: "not found" }]);
    expect(outcome.confirmedSuccess).toEqual(["a", "c", "d"]);
  });

  it("服务端确认部分失败：保留失败 ID、原因与引用（被活跃投放引用的 Flow/Campaign）", async () => {
    const assign = vi
      .fn()
      .mockResolvedValueOnce(
        ok(0, [
          { id: "o1", reason: "Offer 1 is used by active delivery", references: [{ campaignId: "c1", flowId: "f1" }] },
        ]),
      )
      .mockResolvedValueOnce(ok(2));
    const outcome = await runBulkGroupAssignment({
      ids: ["o1", "a", "b", "c"],
      epoch: 0,
      isCurrent: () => true,
      assign,
      pageSize: 2,
    });
    expect(outcome.confirmedFailed).toEqual([
      { id: "o1", reason: "Offer 1 is used by active delivery", references: [{ campaignId: "c1", flowId: "f1" }] },
    ]);
    expect(outcome.confirmedSuccess).toEqual(["a", "b", "c"]);
  });

  it("分片传输中断：本分片 unknown、其后 untried，已确认成功仍返回", async () => {
    const assign = vi
      .fn()
      .mockResolvedValueOnce(ok(2))
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValueOnce(ok(2));
    const outcome = await runBulkGroupAssignment({
      ids: ["a", "b", "c", "d", "e", "f"],
      epoch: 0,
      isCurrent: () => true,
      assign,
      pageSize: 2,
    });
    expect(assign).toHaveBeenCalledTimes(2); // 第三个分片不再发送
    expect(outcome.updated).toBe(2);
    expect(outcome.confirmedSuccess).toEqual(["a", "b"]);
    expect(outcome.unknown).toEqual(["c", "d"]); // 结果未知：先只读对账
    expect(outcome.untried).toEqual(["e", "f"]); // 尚未尝试
    expect(outcome.error).toBe("boom");
    expect(outcome.scopeIntact).toBe(true);
  });

  it("发送前代次已过期：不再发送新分片，未发送标 untried，不触碰界面状态", async () => {
    const epoch = makeSelectionEpoch();
    const started = epoch.current();
    let releaseFirst!: () => void;
    const gate = new Promise<void>((resolve) => (releaseFirst = resolve));
    const assign = vi.fn(async () => {
      await gate;
      return ok(2);
    });
    const outcomePromise = runBulkGroupAssignment({
      ids: ["a", "b", "c", "d"],
      epoch: started,
      isCurrent: epoch.isCurrent,
      assign,
      pageSize: 2,
    });
    // 让运行器停在第一个分片的请求上，此时用户改筛选/清空/离页 → 代次递增。
    await new Promise((resolve) => setTimeout(resolve, 0));
    epoch.bump();
    releaseFirst();
    const outcome = await outcomePromise;
    expect(assign).toHaveBeenCalledTimes(1);
    expect(outcome.unknown).toEqual([]);
    expect(outcome.untried).toEqual(["c", "d"]);
    expect(outcome.confirmedSuccess).toEqual(["a", "b"]);
    expect(outcome.scopeIntact).toBe(false);
  });

  it("BULK_PAGE_SIZE 与服务端 500 上限内的客户端 200 分片一致", () => {
    expect(BULK_PAGE_SIZE).toBe(200);
    expect(BULK_PAGE_SIZE % 100).toBe(0); // 服务端 D1 batch 每段 100
  });
});

describe("#538 maskBulkReason 脱敏", () => {
  it("保留服务端受控原因", () => {
    expect(maskBulkReason("not found")).toBe("not found");
    expect(maskBulkReason("update failed")).toBe("update failed");
  });

  it("压平空白、剥离控制字符、截断自由文本", () => {
    expect(maskBulkReason("a\nb\tc")).toBe("a b c");
    expect(maskBulkReason("\u0000injected\u001f")).toBe("injected");
    expect(maskBulkReason("x".repeat(300)).length).toBe(120);
  });

  it("非法输入回落 unknown", () => {
    expect(maskBulkReason(undefined)).toBe("unknown");
    expect(maskBulkReason(null)).toBe("unknown");
    expect(maskBulkReason("   ")).toBe("unknown");
  });
});

describe("#538 未知项只读对账 classifyReconciled", () => {
  const rows = [
    { id: "c", groupName: "VIP" },
    { id: "d", groupName: null },
    { id: "e", groupName: "Other" },
  ];
  it("目标组一致的视为已应用，不同的待处理，查无此行的另列", () => {
    const result = classifyReconciled(["c", "d", "e", "gone"], "VIP", rows);
    expect(result.alreadyApplied).toEqual(["c"]);
    expect(result.pending).toEqual(["d", "e"]);
    expect(result.missing).toEqual(["gone"]);
  });

  it("清空分组（目标 null）按未分组归属判定", () => {
    const result = classifyReconciled(["c", "d"], null, rows);
    expect(result.alreadyApplied).toEqual(["d"]);
    expect(result.pending).toEqual(["c"]);
  });

  it("对账分类不发起任何写请求（纯分类）", () => {
    // 编译期已保证输入仅为行快照；此处验证空输入幂等。
    expect(classifyReconciled([], "VIP", [])).toEqual({ alreadyApplied: [], pending: [], missing: [] });
  });
});

describe("#538 makeSelectionEpoch", () => {
  it("bump 使旧代次失效，普通翻页不递增", () => {
    const epoch = makeSelectionEpoch();
    const first = epoch.current();
    expect(epoch.isCurrent(first)).toBe(true);
    epoch.bump();
    expect(epoch.isCurrent(first)).toBe(false);
    expect(epoch.isCurrent(epoch.current())).toBe(true);
  });
});
