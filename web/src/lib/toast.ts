// toast.ts —— #881 Phase2：前端「微交互闭环」的统一 Mantine notifications 入口。
// 收敛分散的 notifications.show/alert/setTimeout 提示为一致的成功/失败/信息三态：
//   - 成功：绿色，短时（3s），操作完成即关；
//   - 失败：红色，长时（6s），文案可操作（含 "可重试" 语义，配合页面既有 Retry/重试按钮兜底）；
//   - 信息：蓝色，短时（3s）。
// 失败不静默：一律给出可读文案；调用方可取回标题/文案在上方内联 error 区再补一层兜底 UI。
import { notifications } from "@mantine/notifications";

export type ToastTone = "success" | "error" | "info";

const TONE_CONFIG: Record<ToastTone, { color: string; autoClose: number }> = {
  success: { color: "green", autoClose: 3000 },
  error: { color: "red", autoClose: 6000 },
  info: { color: "blue", autoClose: 3000 },
};

export interface ToastOptions {
  /** 传 id 时 Mantine 用同一 id 更新而非叠加，避免重复失败/重试时堆 toast。 */
  id?: string;
  /** 覆盖该 tone 的默认停留时长。 */
  duration?: number;
  title?: string;
}

export function toastToneConfig(tone: ToastTone): { color: string; autoClose: number } {
  return TONE_CONFIG[tone];
}

/** 唯一展示入口：node 单测/SSR 无 DOM 时为空操作，浏览器端走 Mantine notifications。 */
export function toast(tone: ToastTone, message: string, opts: ToastOptions = {}): void {
  if (typeof document === "undefined") return;
  const { color, autoClose } = TONE_CONFIG[tone];
  notifications.show({
    message,
    ...(opts.title ? { title: opts.title } : {}),
    color,
    autoClose: opts.duration ?? autoClose,
    ...(opts.id ? { id: opts.id } : {}),
  });
}

export function toastSuccess(message: string, opts?: ToastOptions): void {
  toast("success", message, opts);
}

export function toastError(message: string, opts?: ToastOptions): void {
  toast("error", message, opts);
}

export function toastInfo(message: string, opts?: ToastOptions): void {
  toast("info", message, opts);
}
