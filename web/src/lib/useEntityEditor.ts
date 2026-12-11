// useEntityEditor.ts —— #881 Phase2：实体编辑「微交互闭环」反馈 hook。
// 统一 新建/编辑/删除(归档)/Flow 行级动作(克隆/归档/关联/解绑) 的成功/失败反馈：
//   - 成功：统一成功 toast（走 toast.ts 三态）；
//   - 失败：统一失败 toast（红色、可操作文案、err id 去重防连点堆叠），并返回文案给内联兜底 UI。
// 页面内联的脏追踪 / 提交快照 / 查询逻辑保留在页内（本 hook 只负责结果反馈这一横切关注点）。
// 反馈决策集中在 entity-feedback.ts 的 `createEntityFeedback`（纯、可注入 toast 实现，便于 node 单测）；
// 本 hook 只做接线：稳定 fail id + 默认 toast 实现。
import { createEntityFeedback, type EntityEditorFeedback, type EntityFeedbackToasts } from "./entity-feedback";
import { toastError, toastInfo, toastSuccess } from "./toast";

export { createEntityFeedback, type EntityEditorFeedback, type EntityFeedbackToasts } from "./entity-feedback";

export interface UseEntityEditorResult {
  singular: string;
  feedback: EntityEditorFeedback;
}

export function useEntityEditor(singular: string): UseEntityEditorResult {
  // 同一实体失败 toast 用稳定 id（由 singular 派生，跨重渲染不变）：连点/重试期间 Mantine 更新而非叠加。
  const failId = `entity-fail-${singular}`;
  const toasts: EntityFeedbackToasts = { success: toastSuccess, info: toastInfo, error: toastError };
  return { singular, feedback: createEntityFeedback(singular, failId, toasts) };
}
