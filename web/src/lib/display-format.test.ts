import { afterEach, describe, expect, it } from "vitest";
import { setDisplayCurrency, setDisplayMoneyDecimals } from "./display-currency";
import { fmtMoney } from "./report";
import { formatTimezoneOption } from "../components/TimezoneSelect";

describe("timezone UTC offset label & configurable money decimals", () => {
  afterEach(() => {
    setDisplayCurrency("USD");
    setDisplayMoneyDecimals(2);
  });

  it("prefixes IANA timezone options with their UTC offset", () => {
    expect(formatTimezoneOption("Asia/Shanghai")).toBe("(UTC+8) Asia/Shanghai");
    expect(formatTimezoneOption("UTC")).toBe("(UTC+0) UTC");
  });

  it("formats cost and revenue with configured currency symbol and decimal places (e.g. 0.0004)", () => {
    setDisplayCurrency("USD");
    setDisplayMoneyDecimals(4);
    expect(fmtMoney(0.0004)).toBe("$0.0004");
    expect(fmtMoney(12.5)).toBe("$12.5000");

    setDisplayCurrency("EUR");
    setDisplayMoneyDecimals(5);
    expect(fmtMoney(0.00045)).toBe("€0.00045");
  });
});
