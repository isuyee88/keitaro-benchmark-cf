import { toneOf, trendGlyph } from "../lib/conditional-format";

// #54：条件格式单元格——红/绿 + ▲▼ 双通道；zero/null 保持中性文本。
// text 由调用方用现有 fmtMoney/fmtPct 产出，本组件只负责语义染色与符号。
// #48：highlightTone 命中时优先用规则色（规则色与符号仍双通道），未命中回落 sign(值)。
// #676：prof 标记的正值走 tc-prof（正 profit/roi 的绿字+喷涂底+左缘，区别于普通 tc-pos）。
export default function ToneValue({
  value,
  text,
  forcedTone,
  prof,
}: {
  value: number | null | undefined;
  text: string;
  /** #48：自定义指标 Highlighting 规则命中的色调；不传走默认 sign(值)。 */
  forcedTone?: "neg" | "pos" | null;
  /** #676：本单元格是 profit/roi（正值用 tc-prof 绿专档而非普通 tc-pos）。 */
  prof?: boolean;
}) {
  const tone = forcedTone ?? toneOf(value);
  if (tone === "zero") return <span>{text}</span>;
  const cls = tone === "pos" ? (prof ? "tc-pos tc-prof" : "tc-pos") : "tc-neg";
  return (
    <span className={cls}>
      {trendGlyph(tone)} {text}
    </span>
  );
}
