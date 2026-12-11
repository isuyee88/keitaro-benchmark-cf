import { describe, expect, it } from "vitest";
import { toastToneConfig } from "./toast";

describe("toast.ts 统一三态配置（#881 Phase2 微交互闭环）", () => {
  it("成功/失败/信息三态颜色与停留时长统一", () => {
    expect(toastToneConfig("success")).toEqual({ color: "green", autoClose: 3000 });
    expect(toastToneConfig("error")).toEqual({ color: "red", autoClose: 6000 });
    expect(toastToneConfig("info")).toEqual({ color: "blue", autoClose: 3000 });
  });
});
