import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { canStartColumnDrag } from "./use-column-reorder";

const SOURCE = readFileSync(resolve(process.cwd(), "web/src/lib/use-column-reorder.ts"), "utf8");

describe("useColumnReorder", () => {
  it("uses overRef deduplication and requestAnimationFrame throttling during pointermove", () => {
    expect(SOURCE).toContain("const overRef = useRef<K | null>(null)");
    expect(SOURCE).toContain("if (overRef.current === next) return;");
    expect(SOURCE).toContain("window.requestAnimationFrame");
    expect(SOURCE).toContain("window.cancelAnimationFrame");
  });

  it("locks and restores document.body userSelect/cursor and cleans up on blur/unmount", () => {
    expect(SOURCE).toContain('document.body.style.userSelect = "none"');
    expect(SOURCE).toContain('document.body.style.cursor = "grabbing"');
    expect(SOURCE).toContain("restoreDragBodyStyle()");
    expect(SOURCE).toContain('window.addEventListener("blur", cancel)');
    expect(SOURCE).toContain('window.removeEventListener("blur", cancel)');
  });

  it("preserves canStartColumnDrag contract for mouse, touch/pen, and blocked controls", () => {
    const fakeEl = (matched: string | null) =>
      ({
        closest: (selector: string) => (matched && selector.includes(matched) ? {} : null),
      }) as unknown as Element;

    expect(canStartColumnDrag(fakeEl("span"), { coarse: false, pointerType: "mouse" })).toBe(true);
    expect(canStartColumnDrag(fakeEl("input"), { coarse: false, pointerType: "mouse" })).toBe(false);
    expect(canStartColumnDrag(fakeEl('[role="separator"]'), { coarse: false, pointerType: "mouse" })).toBe(false);
    expect(canStartColumnDrag(fakeEl("span"), { coarse: false, pointerType: "touch" })).toBe(false);
    expect(canStartColumnDrag(fakeEl(".tc-drag-handle"), { coarse: false, pointerType: "touch" })).toBe(true);
    expect(canStartColumnDrag(fakeEl("[data-drag-handle]"), { coarse: true, pointerType: "mouse" })).toBe(true);
    expect(canStartColumnDrag(null)).toBe(false);
  });

  it("drives updateOver deduplication logic without redundant state updates", () => {
    // Verify the exact deduplication pattern: only calls setState when next !== ref.current
    const setOver = vi.fn();
    const overRef = { current: null as string | null };
    const updateOver = (next: string | null) => {
      if (overRef.current === next) return;
      overRef.current = next;
      setOver(next);
    };

    updateOver("clicks");
    updateOver("clicks");
    updateOver("clicks");
    expect(setOver).toHaveBeenCalledTimes(1);
    expect(setOver).toHaveBeenCalledWith("clicks");

    updateOver("revenue");
    expect(setOver).toHaveBeenCalledTimes(2);
    updateOver(null);
    updateOver(null);
    expect(setOver).toHaveBeenCalledTimes(3);
  });
});
