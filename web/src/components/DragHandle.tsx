/** 参考报表表头的六点拖拽手柄（视觉等价；拖拽调列序在 M6.5 接）。 */
export default function DragHandle() {
  return (
    <svg
      aria-hidden="true"
      width="8"
      height="12"
      viewBox="0 0 8 12"
      className="shrink-0 tc-drag-dots"
      focusable="false"
    >
      {[2, 6, 10].map((y) => (
        <g key={y}>
          {/* #56：填充色走语义 token（.tc-drag-dots circle），SVG 属性不支持 var()。 */}
          <circle cx="2" cy={y} r="1" />
          <circle cx="6" cy={y} r="1" />
        </g>
      ))}
    </svg>
  );
}
