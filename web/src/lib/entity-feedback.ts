// entity-feedback.ts —— #881 Phase2：实体编辑「微交互闭环」的纯文案/错误/反馈归一层。
// 只含纯函数/纯工厂（不 import Mantine / notifications），便于 node 单测直接覆盖；
// 展示层（toast）与 hook 在 toast.ts / useEntityEditor.ts 里组合它。
import { ApiError } from "./api";

export type EntityFeedbackResolver = (key: string, defaultValue: string, values?: Record<string, unknown>) => string;

function feedbackMessage(
  t: EntityFeedbackResolver | undefined,
  key: string,
  fallback: string,
  values?: Record<string, unknown>,
): string {
  return t ? t(`entityFeedback.${key}`, fallback, values) : fallback;
}

/** 保存成功文案：新建 → "created"，编辑 → "saved"（与既有语义一致）。 */
export function entitySavedMessage(singular: string, isNew: boolean, t?: EntityFeedbackResolver): string {
  return isNew
    ? feedbackMessage(t, "created", `${singular} created`, { singular })
    : feedbackMessage(t, "saved", `${singular} saved`, { singular });
}

/** 归档成功文案（删除语义 = archive）。 */
export function entityArchivedMessage(singular: string, t?: EntityFeedbackResolver): string {
  return feedbackMessage(t, "archived", `${singular} archived`, { singular });
}

/** 失败回退文案：非空字符串视为已格式化消息直接透传；未知错误/非 Error 统一兜底。 */
export function entityErrorMessage(err: unknown, fallback: string): string {
  if (typeof err === "string") return err.trim() !== "" ? err : fallback;
  return typeof err === "object" && err !== null && "message" in err && typeof (err as Error).message === "string"
    ? (err as Error).message
    : fallback;
}

/**
 * flows 归档 409：服务端带回 referencedBy（仍被这些 Campaign 关联）——提示先 detach，
 * 而不是把用户丢在只有一句 "failed" 的死路。从 EntityEditor 页面内联逻辑抽出，保持行为不变。
 */
export function archiveFlowErrorText(error: unknown, t?: EntityFeedbackResolver): string {
  if (error instanceof ApiError) {
    const referencedBy = error.referencedBy;
    if (referencedBy.length > 0) {
      return feedbackMessage(
        t,
        "usedByCampaigns",
        `Used by Campaigns: ${referencedBy.join(", ")}. Detach the Flow from them before archiving.`,
        { campaigns: referencedBy.join(", ") },
      );
    }
    return error.message;
  }
  return error instanceof Error ? error.message : String(error);
}

// —— 统一反馈决策（独立于 toast 实现，可注入 spy 单测） ——

export interface EntityEditorFeedback {
  /** 保存/新建成功反馈。 */
  saved(isNew: boolean): void;
  /** 归档（删除语义）成功反馈。 */
  archived(): void;
  /**
   * 统一失败反馈：toast 红色 + 可操作文案，并返回该文案供页面内联兜底 error 区复用
   * （表单校验失败 / 并发提交被拒 / 网络失败等都能看到明确原因，不静默）。
   */
  fail(err: unknown, fallback: string): string;
  /** 行级/局部动作成功（克隆/归档/更新关联/解绑等）。 */
  flowOk(message: string): void;
}

/** toast 实现注入点：默认接 toast.ts 三态；单测可注入 spy 断言。 */
export interface EntityFeedbackToasts {
  success(message: string): void;
  info(message: string): void;
  error(message: string, opts?: { id?: string; duration?: number; title?: string }): void;
}

/** 纯反馈决策：给定文案来源与 toast 实现，返回统一成功/失败动作。 */
export function createEntityFeedback(
  singular: string,
  failId: string,
  t: EntityFeedbackToasts,
  translate?: EntityFeedbackResolver,
): EntityEditorFeedback {
  return {
    saved: (isNew) => t.success(entitySavedMessage(singular, isNew, translate)),
    archived: () => t.info(entityArchivedMessage(singular, translate)),
    flowOk: (message) => t.success(message),
    fail: (err, fallback) => {
      const msg = entityErrorMessage(err, fallback);
      t.error(msg, { id: failId });
      return msg;
    },
  };
}
