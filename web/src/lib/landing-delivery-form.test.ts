// landing-delivery-form.test.ts —— #294 画廊 L07/L08/L14 的客户端字段/载荷回归。
import { describe, expect, it } from "vitest";

import { landingFormError, landingVariantPayload } from "./landing-delivery-form";

const origin = "https://tracker.example";

describe("#294 L08 Landing Redirect URL form feedback", () => {
  it("accepts an external HTTPS URL and rejects empty/unsafe/relative targets", () => {
    expect(landingFormError({ type: "redirect", url: "https://lp.example/audit?q={keyword}" }, origin)).toBe("");
    expect(landingFormError({ type: "redirect", url: "" }, origin)).not.toBe("");
    expect(landingFormError({ type: "redirect", url: "javascript:alert(1)" }, origin)).not.toBe("");
    expect(landingFormError({ type: "redirect", url: "https://lp.example/?_cta=forged" }, origin)).not.toBe("");
    expect(landingFormError({ type: "redirect", url: "https://tracker.example/path" }, origin)).not.toBe("");
    expect(landingFormError({ type: "local", url: "anything" }, origin)).toBe("");
  });
});

describe("#294 L14 Landing Action form feedback", () => {
  it("requires an action type for type=action", () => {
    expect(landingFormError({ type: "action", action_type: "" }, origin)).not.toBe("");
    expect(landingFormError({ type: "action", action_type: "do_nothing" }, origin)).toBe("");
    expect(landingFormError({ type: "action", action_type: "show_text", action_payload: "hi" }, origin)).toBe("");
  });
});

describe("#294 L07/L14 inactive variant fields are cleared on save/reopen", () => {
  it("redirect variant keeps url/redirect_type and drops html/folder/action fields", () => {
    expect(
      landingVariantPayload(
        { type: "redirect", url: "https://lp.example/", redirect_type: "meta" },
        { name: "lp", html: "<p>x</p>", folder: "z", url: "https://lp.example/", redirect_type: "meta" },
      ),
    ).toEqual({
      name: "lp",
      html: null,
      folder: null,
      url: "https://lp.example/",
      redirect_type: "meta",
      action_type: null,
      action_payload: null,
    });
  });

  it("action variant keeps action fields and drops url/redirect_type", () => {
    expect(
      landingVariantPayload(
        { type: "action", action_type: "show_text", action_payload: "hello" },
        {
          name: "lp",
          html: "<p>x</p>",
          url: null,
          redirect_type: "302",
          action_type: "show_text",
          action_payload: "hello",
        },
      ),
    ).toEqual({
      name: "lp",
      html: "<p>x</p>",
      url: null,
      redirect_type: "302",
      action_type: "show_text",
      action_payload: "hello",
    });
  });

  it("local/preload variant drops url/redirect_type/action fields", () => {
    expect(
      landingVariantPayload(
        { type: "local", html: "<p>x</p>" },
        {
          name: "lp",
          html: "<p>x</p>",
          url: "https://lp.example/",
          redirect_type: "meta",
          action_type: "do_nothing",
          action_payload: "",
        },
      ),
    ).toEqual({
      name: "lp",
      html: "<p>x</p>",
      url: null,
      redirect_type: "302",
      action_type: null,
      action_payload: null,
    });
  });
});
