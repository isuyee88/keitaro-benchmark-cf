// #287 行详情弹层（共享组件）：Clicks/Conversions 日志行打开的可访问性弹层。
// 对标参考端 CL21/CV07（Keitaro Click/Conversion details）：Esc / 点击遮罩关闭，role=dialog + aria-label。
import { useEffect, useRef } from "react";
import type { DetailSection } from "./row-details";
import { DETAIL_STATE_TEXT } from "./row-details";

interface RowDetailsDialogProps {
  /** aria-label 与测试定位名，如 "Click details"。 */
  title: string;
  sections: DetailSection[];
  onClose: () => void;
}

/** 三态字段行：data-state 供 e2e 断言；仅 value 态渲染原始值，其余由 DETAIL_STATE_TEXT 决定。 */
function DetailFieldRow({ field }: { field: DetailSection["fields"][number] }) {
  return (
    <div className="flex justify-between gap-4 py-1" data-testid={`detail-field-${field.key}`} data-state={field.state}>
      <dt className="text-[var(--tc-text-muted)]">{field.label}</dt>
      <dd className="text-right break-all">{field.state === "value" ? field.value : DETAIL_STATE_TEXT[field.state]}</dd>
    </div>
  );
}

export default function RowDetailsDialog({ title, sections, onClose }: RowDetailsDialogProps) {
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    closeRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        data-testid="row-details-dialog"
        className="max-h-[80vh] w-[min(560px,92vw)] overflow-y-auto rounded border border-[var(--tc-border)] bg-[var(--tc-surface)] p-4 text-[var(--tc-text)] shadow-lg"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="mb-2 flex items-center justify-between">
          <h2 className="page-title">{title}</h2>
          <button type="button" ref={closeRef} className="tc-btn" aria-label="Close details" onClick={onClose}>
            Close
          </button>
        </div>
        {sections.map((section) => (
          <section key={section.title} className="mb-3">
            <h3 className="mb-1 text-sm font-semibold">{section.title}</h3>
            <dl className="text-sm">
              {section.fields.map((f) => (
                <DetailFieldRow key={f.key} field={f} />
              ))}
            </dl>
          </section>
        ))}
      </div>
    </div>
  );
}
