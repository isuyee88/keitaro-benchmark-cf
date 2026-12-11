import { describe, expect, it, vi } from "vitest";
import { ApiError } from "./api";
import {
  archiveFlowErrorText,
  createEntityFeedback,
  entityArchivedMessage,
  entityErrorMessage,
  entitySavedMessage,
  type EntityFeedbackToasts,
} from "./entity-feedback";

describe("entity-feedback 纯文案/错误归一（#881 Phase2 微交互闭环）", () => {
  it("保存/新建/归档文案与既有语义一致", () => {
    expect(entitySavedMessage("Campaign", false)).toBe("Campaign saved");
    expect(entitySavedMessage("Flow", true)).toBe("Flow created");
    expect(entityArchivedMessage("Flow")).toBe("Flow archived");
  });

  it("失败文案归一：Error 取 message，非空字符串透传，其余兜底 fallback", () => {
    expect(entityErrorMessage(new Error("boom"), "fallback")).toBe("boom");
    expect(entityErrorMessage("Used by Campaigns: 3", "fallback")).toBe("Used by Campaigns: 3");
    expect(entityErrorMessage("", "fallback")).toBe("fallback");
    expect(entityErrorMessage(undefined, "fallback")).toBe("fallback");
    expect(entityErrorMessage(null, "fallback")).toBe("fallback");
    expect(entityErrorMessage(42, "fallback")).toBe("fallback");
  });

  it("archiveFlowErrorText：普通 Error / 非 Error 兜底", () => {
    expect(archiveFlowErrorText(new Error("boom"))).toBe("boom");
    expect(archiveFlowErrorText("boom")).toBe("boom");
  });

  it("archiveFlowErrorText：409 referencedBy 列出引用方 Campaign 并要求先 detach", () => {
    const err = new ApiError("Conflict", 409, undefined, { referencedBy: [3, "7"] });
    expect(archiveFlowErrorText(err)).toBe("Used by Campaigns: 3, 7. Detach the Flow from them before archiving.");
  });

  it("archiveFlowErrorText：referencedBy 缺失/类型不符时回退到 message", () => {
    expect(archiveFlowErrorText(new ApiError("plain", 409))).toBe("plain");
    expect(archiveFlowErrorText(new ApiError("bad", 409, undefined, { referencedBy: "nope" }))).toBe("bad");
  });
});

function spyToasts(): {
  toasts: EntityFeedbackToasts;
  success: ReturnType<typeof vi.fn>;
  info: ReturnType<typeof vi.fn>;
  error: ReturnType<typeof vi.fn>;
} {
  const success = vi.fn();
  const info = vi.fn();
  const error = vi.fn();
  return { toasts: { success, info, error }, success, info, error };
}

describe("createEntityFeedback（#881 Phase2 统一反馈决策）", () => {
  it("新建/保存/归档走统一 success/info toast，文案一致", () => {
    const { toasts, success, info } = spyToasts();
    const fb = createEntityFeedback("Flow", "entity-fail-Flow", toasts);
    fb.saved(true);
    fb.saved(false);
    fb.archived();
    expect(success).toHaveBeenNthCalledWith(1, "Flow created");
    expect(success).toHaveBeenNthCalledWith(2, "Flow saved");
    expect(info).toHaveBeenCalledWith("Flow archived");
  });

  it("行级动作成功 flowOk 走成功 toast", () => {
    const { toasts, success } = spyToasts();
    const fb = createEntityFeedback("Flow", "entity-fail-Flow", toasts);
    fb.flowOk("Flow cloned");
    expect(success).toHaveBeenCalledWith("Flow cloned");
  });

  it("失败：toast 用稳定 id 去重（连点/重试不堆叠），并返回文案供内联兜底", () => {
    const { toasts, error } = spyToasts();
    const fb = createEntityFeedback("Flow", "entity-fail-Flow", toasts);
    const msg = fb.fail(new Error("boom"), "fallback");
    expect(error).toHaveBeenCalledWith("boom", { id: "entity-fail-Flow" });
    expect(msg).toBe("boom");
  });

  it("失败兜底：非空字符串透传（含 archiveFlowErrorText 的引用方文案），其余用 fallback", () => {
    const { toasts, error } = spyToasts();
    const fb = createEntityFeedback("Campaign", "entity-fail-Campaign", toasts);
    const msg = fb.fail("Used by Campaigns: 3", "Unavailable");
    expect(error).toHaveBeenCalledWith("Used by Campaigns: 3", { id: "entity-fail-Campaign" });
    expect(msg).toBe("Used by Campaigns: 3");
  });
});
