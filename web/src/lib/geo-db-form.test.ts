// geo-db-form.test.ts —— #1547：GeoDbs 最后一项代理分类不得静默取消。
import { describe, expect, it } from "vitest";

import { isLastProxyClass, toggleProxyClass } from "./geo-db-form";

describe("toggleProxyClass", () => {
  it("removes a class when more than one remains", () => {
    expect(toggleProxyClass(["tor", "vpn"], "tor", false)).toEqual({ classes: ["vpn"], blocked: false });
  });

  it("blocks removing the last proxy class instead of silently ignoring the click", () => {
    expect(isLastProxyClass(["tor"], "tor")).toBe(true);
    expect(toggleProxyClass(["tor"], "tor", false)).toEqual({ classes: ["tor"], blocked: true });
  });

  it("adds a class and keeps order stable", () => {
    expect(toggleProxyClass(["tor"], "abuse", true)).toEqual({ classes: ["tor", "abuse"], blocked: false });
  });

  it("removing an unchecked class is a no-op", () => {
    expect(toggleProxyClass(["tor", "vpn"], "abuse", false)).toEqual({ classes: ["tor", "vpn"], blocked: false });
  });
});
