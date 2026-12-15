// settings-feedback.test.ts —— #1547：设置页 error/savedKey 按 section 隔离，异步滞留不串页。
import { describe, expect, it } from "vitest";

import {
  initialSettingsFeedback,
  settingsFeedbackOnSection,
  settingsSaveSettled,
  settingsSaveStarted,
} from "./settings-feedback";

describe("settings feedback section isolation", () => {
  it("switching section drops the previous page's error and saved state", () => {
    let feedback = initialSettingsFeedback("main");
    feedback = settingsSaveStarted(feedback, "main", "main");
    feedback = settingsSaveSettled(feedback, "main", "main", "save failed");
    expect(feedback.error).toBe("save failed");

    const switched = settingsFeedbackOnSection(feedback, "bots");
    expect(switched).toEqual(initialSettingsFeedback("bots"));
    expect(switched.error).toBeNull();
    expect(switched.savedKey).toBeNull();
    expect(switched.savingKey).toBeNull();
  });

  it("keeps identity when the section did not change", () => {
    const feedback = settingsSaveSettled(initialSettingsFeedback("main"), "main", "main", null);
    expect(settingsFeedbackOnSection(feedback, "main")).toBe(feedback);
  });

  it("clears previous error and saved state when a new save starts", () => {
    let feedback = settingsSaveSettled(initialSettingsFeedback("main"), "main", "main", null);
    expect(feedback.savedKey).toBe("main");
    feedback = settingsSaveStarted(feedback, "main", "main");
    expect(feedback.savedKey).toBeNull();
    expect(feedback.error).toBeNull();
    expect(feedback.savingKey).toBe("main");
  });

  it("records success only for the section that started the save", () => {
    const started = settingsSaveStarted(initialSettingsFeedback("main"), "main", "main");
    const settled = settingsSaveSettled(started, "main", "main", null);
    expect(settled.savedKey).toBe("main");
    expect(settled.error).toBeNull();
    expect(settled.savingKey).toBeNull();
  });

  it("a late completion from another section cannot leak into the current page", () => {
    const started = settingsSaveStarted(initialSettingsFeedback("main"), "main", "main");
    // User already moved to bots: state was reset for the new section.
    const onBots = initialSettingsFeedback("bots");
    const settled = settingsSaveSettled(onBots, "main", "main", "old failure");
    expect(settled).toBe(onBots);
    expect(settled.error).toBeNull();
    expect(settled.savedKey).toBeNull();
  });

  it("a failed save clears saved state and reports the error", () => {
    let feedback = settingsSaveSettled(initialSettingsFeedback("system"), "system", "system", null);
    feedback = settingsSaveStarted(feedback, "system", "system");
    feedback = settingsSaveSettled(feedback, "system", "system", "boom");
    expect(feedback.error).toBe("boom");
    expect(feedback.savedKey).toBeNull();
    expect(feedback.savingKey).toBeNull();
  });
});
