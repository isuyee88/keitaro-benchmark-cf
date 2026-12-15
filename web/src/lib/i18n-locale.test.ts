// #1549 locale governance: en-US/zh-CN must stay 100% aligned (same key set, same placeholders,
// non-empty values) and the shared extraction surfaces must resolve to semantic keys.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { FILTER_FIELDS } from "../../../shared/table-filters";
import { HELP_TOPICS } from "./help";

const readLocale = (name: string): Record<string, string> =>
  JSON.parse(readFileSync(fileURLToPath(new URL(`../locales/${name}.json`, import.meta.url)), "utf8")) as Record<
    string,
    string
  >;

const en = readLocale("en-US");
const zh = readLocale("zh-CN");

const placeholders = (value: string) => [...value.matchAll(/\{\{\s*([\w.]+)\s*\}\}/g)].map((m) => m[1]).sort();

describe("#1549 locale key parity", () => {
  it("keeps en-US and zh-CN key sets identical", () => {
    expect(Object.keys(en).sort()).toEqual(Object.keys(zh).sort());
  });

  it("has no empty translations and preserves interpolation placeholders", () => {
    for (const key of Object.keys(en)) {
      expect(`en:${key}=${en[key]}`).not.toMatch(/=\s*$/);
      expect(`zh:${key}=${zh[key]}`).not.toMatch(/=\s*$/);
      expect(placeholders(zh[key] ?? ""), `placeholders for ${key}`).toEqual(placeholders(en[key] ?? ""));
    }
  });

  it("keeps legacy opaque keys for compatibility while adding semantic replacements", () => {
    // #1549 不删除既有 _N key（渐进迁移，老调用方仍可解析），但共享底座已有语义 key。
    expect(en["_24"]).toBe("Close");
    for (const key of [
      "common.close",
      "common.cancel",
      "common.confirm",
      "common.apply",
      "common.reset",
      "common.retry",
      "common.previousPage",
      "common.nextPage",
      "common.firstPage",
      "common.lastPage",
      "common.itemsPerPage",
      "common.columnSettings",
      "common.timezoneNote",
      "login.title",
      "login.username",
      "login.password",
      "login.submit",
      "notFound.title",
    ]) {
      expect(en[key], key).toBeTruthy();
      expect(zh[key], key).toBeTruthy();
      expect(en[key]).not.toBe(zh[key]);
    }
    // Shared semantic keys must not drift to Close/Cancel misuse.
    expect(en["common.close"]).toBe("Close");
    expect(zh["common.close"]).toBe("关闭");
    expect(en["common.cancel"]).toBe("Cancel");
    expect(zh["common.cancel"]).toBe("取消");
    expect(en["common.confirm"]).toBe("Confirm");
    expect(zh["common.confirm"]).toBe("确认");
  });

  it("localizes every log column label and every filter label/option", () => {
    // log.col.<key> keys are asserted in log-labels.test.ts; here ensure the ui.<label> source
    // catalog used by FilterDialog and entity lists is fully translated.
    for (const scope of ["clicks", "conversions", "report"] as const) {
      for (const field of FILTER_FIELDS[scope]) {
        expect(zh[`ui.${field.label}`], `filter field label ${field.label}`).toBeTruthy();
        for (const option of field.options ?? []) {
          expect(zh[`ui.${option.label}`], `filter option label ${option.label}`).toBeTruthy();
        }
      }
    }
    // Schema/identifier names stay identical by design.
    const identity = new Set(["log.col.ip", "log.col.isp", "log.col.asn", "log.col.cfRay", "log.col.requestedWith"]);
    for (const key of Object.keys(en).filter((name) => name.startsWith("log.col."))) {
      expect(zh[key], key).toBeTruthy();
      if (identity.has(key)) expect(zh[key], key).toBe(en[key]);
      else expect(zh[key], key).not.toBe(en[key]);
    }
  });

  it("provides localized in-app help content for every topic paragraph", () => {
    for (const [topic, content] of Object.entries(HELP_TOPICS)) {
      content.paragraphs.forEach((paragraph, index) => {
        const key = `help.${topic}.p${index + 1}`;
        expect(en[key], key).toBe(paragraph);
        expect(zh[key], `${key} zh`).toBeTruthy();
        expect(zh[key], `${key} translated`).not.toBe(paragraph);
      });
    }
  });
});
