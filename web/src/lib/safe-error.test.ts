/**
 * @module web/src/lib/safe-error.test
 * Unit tests for #1644 P1 safe user-facing error copy formatting.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { ApiError } from "./api";
import { safeErrorMessage } from "./safe-error";

describe("safeErrorMessage (#1644 P1)", () => {
  it("maps auth, permission, not-found, rate-limit, and 5xx ApiErrors to safe copy", () => {
    expect(safeErrorMessage(new ApiError("JWT invalid", 401))).toContain("Session expired");
    expect(safeErrorMessage(new ApiError("Forbidden", 403))).toContain("permission");
    expect(safeErrorMessage(new ApiError("Missing row", 404))).toContain("not found");
    expect(safeErrorMessage(new ApiError("Burst", 429))).toContain("Too many requests");
    expect(safeErrorMessage(new ApiError("D1_ERROR: SQLITE_CONSTRAINT", 500))).toBe(
      "Server error. Please try again later.",
    );
  });

  it("preserves concise safe 4xx validation messages while redacting internal leaks", () => {
    expect(safeErrorMessage(new ApiError("Username already exists", 400))).toBe("Username already exists");
    expect(safeErrorMessage(new ApiError("SQLITE_BUSY: database is locked", 400), "Save failed")).toBe("Save failed");
    expect(safeErrorMessage(new ApiError("D1_ERROR: conflict", 409))).toContain("Conflict");
  });

  it("redacts raw network/runtime errors and stack traces", () => {
    expect(safeErrorMessage(new TypeError("fetch failed"), "Could not save")).toBe("Could not save");
    expect(safeErrorMessage(new Error("Boom\n  at handler (worker.ts:12:4)"), "Failed")).toBe("Failed");
    expect(safeErrorMessage(null, "Fallback")).toBe("Fallback");
  });

  it("ensures all 4 entity editors render safeErrorMessage instead of raw (err as Error).message", () => {
    const editors = [
      "CampaignEditorSection.tsx",
      "FullpageEditorSection.tsx",
      "LandingEditorSection.tsx",
      "StandardEditorSection.tsx",
    ];
    for (const file of editors) {
      const src = readFileSync(resolve(__dirname, "../pages/entity-editor", file), "utf8");
      expect(src).toContain("safeErrorMessage(err)");
      expect(src).not.toContain("(err as Error).message");
    }
  });
});
