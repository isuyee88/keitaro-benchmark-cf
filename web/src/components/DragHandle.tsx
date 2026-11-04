/** 参考报表表头的六点拖拽手柄（视觉等价；拖拽调列序在 M6.5 接）。 */
export default function DragHandle() {
  return (
    <svg
      aria-hidden="true"
      width="8"
      height="12"
      viewBox="0 0 8 12"
      className="shrink-0"
      focusable="false"
    >
      {[2, 6, 10].map((y) => (
        <g key={y}>
          <circle cx="2" cy={y} r="1" fill="#BDBDBD" />
          <circle cx="6" cy={y} r="1" fill="#BDBDBD" />
        </g>
      ))}
    </svg>
  );
}
