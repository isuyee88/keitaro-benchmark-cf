import { describe, expect, it } from "vitest";
import { EMPTY_TASK_FORM, monitoringTaskFormError, monitoringTaskPayload, taskToForm } from "./monitoring-task-form";

const valid = { ...EMPTY_TASK_FORM, target_value: "https://example.org/probe" };

describe("Monitoring task form contract", () => {
  it.each([
    { target_type: "unknown" },
    { condition_type: "unknown" },
    { action_type: "unknown", action_value: "https://example.org/action" },
    { state: "unknown" },
  ])("rejects unsupported enum values before creating a task: %j", (patch) => {
    expect(monitoringTaskFormError({ ...valid, ...patch })).not.toBe("");
  });

  it("normalizes an immutable payload and roundtrips form-only values", () => {
    const form = {
      ...valid,
      target_value: "  https://example.org/probe  ",
      condition_type: "always",
      condition_value: "unused",
      action_type: "do_nothing",
      action_value: "unused",
      alternative_urls: " https://a.example/ \r\n\n https://b.example/ ",
      scan_page: true,
      interval_minutes: "30",
    };
    const before = { ...form };
    const task = monitoringTaskPayload(form);
    expect(task).toMatchObject({
      target_value: "https://example.org/probe",
      condition_value: null,
      action_value: null,
      alternative_urls: "https://a.example/\nhttps://b.example/",
      scan_page: 1,
      interval_minutes: 30,
    });
    expect(form).toEqual(before);
    expect(taskToForm(task)).toMatchObject({
      condition_value: "",
      action_value: "",
      scan_page: true,
      interval_minutes: "30",
    });
    expect(taskToForm({ ...task, alternative_urls: undefined, scan_page: undefined })).toMatchObject({
      alternative_urls: "",
      scan_page: false,
    });
  });

  it.each(["", "ftp://example.org/", "https://user:secret@example.org/"])(
    "rejects invalid target URL %s",
    (target_value) => {
      expect(monitoringTaskFormError({ ...valid, target_value })).toContain("target URL");
    },
  );
  it.each(["0", "-1", "1.5", "1234567890123456"])("rejects invalid Offer target %s", (target_value) => {
    expect(monitoringTaskFormError({ ...valid, target_type: "offer", target_value })).toContain("Offer ID");
  });
  it.each(["0", "1.5", "1441"])("rejects invalid interval %s", (interval_minutes) => {
    expect(monitoringTaskFormError({ ...valid, interval_minutes })).toContain("whole number");
  });
  it.each(["1", "1440"])("accepts interval boundary %s", (interval_minutes) => {
    expect(monitoringTaskFormError({ ...valid, interval_minutes })).toBe("");
  });
  it("requires and bounds contains text while retaining meaningful whitespace-normalized content", () => {
    for (const condition_type of ["contains", "not_contains"]) {
      expect(monitoringTaskFormError({ ...valid, condition_type, condition_value: "  " })).toContain("condition text");
      expect(
        monitoringTaskPayload({ ...valid, condition_type, condition_value: "  healthy page  " }).condition_value,
      ).toBe("healthy page");
    }
    expect(
      monitoringTaskFormError({ ...valid, condition_type: "contains", condition_value: "x".repeat(1025) }),
    ).toContain("1024");
  });
  it("accepts every supported condition and action with a paused Offer target", () => {
    for (const condition_type of ["url_is_down", "not_respond", "contains", "not_contains", "always", "av_detected"]) {
      for (const action_type of ["disable_flow", "do_nothing", "replace_direct_url", "webhook", "grab_from_page"]) {
        expect(
          monitoringTaskFormError({
            ...valid,
            target_type: "offer",
            target_value: "1",
            state: "paused",
            condition_type,
            condition_value: "marker",
            action_type,
            action_value: "https://example.org/action",
          }),
        ).toBe("");
      }
    }
  });
  it("validates action URLs and counts the primary URL in the replacement limit", () => {
    expect(monitoringTaskFormError({ ...valid, action_type: "webhook" })).toContain("action URL");
    expect(
      monitoringTaskFormError({ ...valid, action_type: "replace_direct_url", action_value: "http://example.org/" }),
    ).toContain("HTTPS");
    expect(monitoringTaskFormError({ ...valid, action_type: "webhook", action_value: "http://example.org/" })).toBe("");
    expect(monitoringTaskFormError({ ...valid, alternative_urls: "http://example.org/" })).toContain(
      "HTTPS replacement",
    );
    const alternatives = Array.from({ length: 16 }, (_, i) => `https://example.org/${i}`).join("\n");
    expect(
      monitoringTaskFormError({ ...valid, action_type: "replace_direct_url", alternative_urls: alternatives }),
    ).toBe("");
    expect(
      monitoringTaskFormError({
        ...valid,
        action_type: "replace_direct_url",
        action_value: "https://example.org/primary",
        alternative_urls: alternatives,
      }),
    ).toContain("at most 16");
  });
  it("bounds target, action and aggregate replacement text lengths", () => {
    expect(monitoringTaskFormError({ ...valid, target_value: `https://example.org/${"x".repeat(2048)}` })).toContain(
      "2048",
    );
    expect(
      monitoringTaskFormError({
        ...valid,
        action_type: "webhook",
        action_value: `https://example.org/${"x".repeat(2048)}`,
      }),
    ).toContain("2048");
    expect(
      monitoringTaskFormError({ ...valid, alternative_urls: `https://example.org/${"x".repeat(32768)}` }),
    ).toContain("replacement URLs");
  });
});
