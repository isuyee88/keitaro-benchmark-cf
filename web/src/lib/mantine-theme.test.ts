import { describe, expect, it } from "vitest";

import { MANTINE_THEME } from "./mantine-theme";

describe("MANTINE_THEME (#676 theme defaultProps)", () => {
  it("keeps the base appearance tokens", () => {
    expect(MANTINE_THEME.fontFamily).toBe("inherit");
    expect(MANTINE_THEME.primaryColor).toBe("blue");
    expect(MANTINE_THEME.defaultRadius).toBe("sm");
  });

  it("pins Anchor, Badge, Modal, Pagination, Tooltip and Table defaultProps", () => {
    const comps = MANTINE_THEME.components ?? {};
    const get = <C>(key: string): C => comps[key as never] as C;
    expect(get<{ defaultProps?: { underline?: string } }>("Anchor")?.defaultProps?.underline).toBe("hover");
    expect(get<{ defaultProps?: { radius?: string } }>("Badge")?.defaultProps?.radius).toBe("sm");
    expect(get<{ defaultProps?: { centered?: boolean } }>("Modal")?.defaultProps?.centered).toBe(true);
    expect(get<{ defaultProps?: { size?: string } }>("Pagination")?.defaultProps?.size).toBe("sm");
    expect(get<{ defaultProps?: { openDelay?: number } }>("Tooltip")?.defaultProps?.openDelay).toBe(400);
    const table = get<{ defaultProps?: { withTableBorder?: boolean; striped?: boolean; verticalSpacing?: string } }>(
      "Table",
    )?.defaultProps;
    expect(table?.withTableBorder).toBe(true);
    expect(table?.striped).toBe(true);
    expect(table?.verticalSpacing).toBe("sm");
  });
});
