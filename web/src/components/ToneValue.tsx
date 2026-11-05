import { toneOf, trendGlyph } from "../lib/conditional-format";

// #54：条件格式单元格——红/绿 + ▲▼ 双通道；zero/null 保持中性文本。
// text 由调用方用现有 fmtMoney/fmtPct 产出，本组件只负责语义染色与符号。
export default function ToneValue({ value, text }: { value: number | null | undefined; text: string }) {
  const tone = toneOf(value);
  if (tone === "zero") return <span>{text}</span>;
  return (
    <span className={tone === "pos" ? "tc-pos" : "tc-neg"}>
      {trendGlyph(tone)} {text}
    </span>
  );
}
