// csv.test.ts —— CSV 解析边界（引号、换行、CRLF、BOM、空行）。
import { describe, it, expect } from "vitest";

import { detectCsvDelimiter, parseCsv } from "./csv";

describe("parseCsv", () => {
  it("基础行/列拆分与 BOM 剥离", () => {
    expect(parseCsv("﻿a,b\n1,2\n")).toEqual([
      ["a", "b"],
      ["1", "2"],
    ]);
  });

  it('引号内逗号/换行与 "" 转义', () => {
    expect(parseCsv('id,note\n1,"a,b"\n2,"line1\nline2"\n3,"say ""hi"""')).toEqual([
      ["id", "note"],
      ["1", "a,b"],
      ["2", "line1\nline2"],
      ["3", 'say "hi"'],
    ]);
  });

  it("未闭合引号抛错；未加引号单元格里的引号按字面处理", () => {
    const NL = String.fromCharCode(10);
    expect(() => parseCsv("a,b" + NL + '1,"oops')).toThrow("unbalanced quotes");
    expect(parseCsv("a" + NL + 'abc"def,ghi')).toEqual([["a"], ['abc"def', "ghi"]]);
  });

  it("CRLF、尾随空列、全空行", () => {
    expect(parseCsv("a,b,\r\n1,2,\r\n\r\n")).toEqual([
      ["a", "b", ""],
      ["1", "2", ""],
    ]);
  });

  it("detects and parses Tab (Excel paste), semicolon and comma delimiters", () => {
    expect(detectCsvDelimiter("a\tb\tc\r\n1\t2\t3")).toBe("\t");
    expect(detectCsvDelimiter("a;b;c\n1;2;3")).toBe(";");
    expect(detectCsvDelimiter("a,b,c\n1,2,3")).toBe(",");
    expect(parseCsv("conversion_id;click_id;revenue\nc1;k1;12,5", ";")).toEqual([
      ["conversion_id", "click_id", "revenue"],
      ["c1", "k1", "12,5"],
    ]);
    expect(parseCsv("a\tb\r\n1\t2", "\t")).toEqual([
      ["a", "b"],
      ["1", "2"],
    ]);
  });
});
