// settings-feedback.ts —— #1547：设置子页反馈状态按 section 隔离。
// 切换 section 时丢弃上一页的 error / saved / saving；旧请求的晚回执不能写入当前页。

export interface SettingsFeedback {
  section: string;
  savingKey: string | null;
  savedKey: string | null;
  error: string | null;
}

export function initialSettingsFeedback(section: string): SettingsFeedback {
  return { section, savingKey: null, savedKey: null, error: null };
}

/** 切换 section 即重置反馈；同一 section 保持引用稳定（避免无谓重渲染）。 */
export function settingsFeedbackOnSection(feedback: SettingsFeedback, section: string): SettingsFeedback {
  return feedback.section === section ? feedback : initialSettingsFeedback(section);
}

export function settingsSaveStarted(feedback: SettingsFeedback, section: string, key: string): SettingsFeedback {
  const base = settingsFeedbackOnSection(feedback, section);
  return { ...base, savingKey: key, savedKey: null, error: null };
}

/**
 * 保存结束：
 * - 当前 section 已不是发起保存的 section → 忽略（晚回执不串页）；
 * - 失败：清 saved 并显示错误；成功：记 savedKey 并清错误；
 * - 只有匹配的 key 才清 savingKey，避免并发保存互相覆盖。
 */
export function settingsSaveSettled(
  feedback: SettingsFeedback,
  section: string,
  key: string,
  error: string | null,
): SettingsFeedback {
  if (feedback.section !== section) return feedback;
  return {
    ...feedback,
    savingKey: feedback.savingKey === key ? null : feedback.savingKey,
    savedKey: error ? null : key,
    error,
  };
}
