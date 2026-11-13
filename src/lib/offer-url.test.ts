import { describe, expect, it } from "vitest";
import { validOfferUrl } from "./offer-url";

describe("Offer URL syntax without template normalization", () => {
  it.each([
    "http://offer.example/{subid}?click={click_id}",
    "https://offer.example/{click_id}?subid={subid}",
    "HTTPS://offer.example/path",
    "https://user:pass@offer.example/path",
    "http://localhost:8810/api/health",
  ])("accepts absolute HTTP(S) %s without independent-only constraints", (url) => {
    expect(validOfferUrl(url)).toBe(true);
  });

  it.each([
    "",
    "http://",
    "https://",
    "/relative",
    "//offer.example/path",
    "javascript:alert(1)",
    "ftp://offer.example/",
    " https://offer.example/",
    "https://offer.example/ ",
    "https://off\ter.example/",
    "https://offer.example/\npath",
    "https://offer.example/\u007fpath",
  ])("rejects missing host or unsupported absolute URL %j", (url) => expect(validOfferUrl(url)).toBe(false));
});
