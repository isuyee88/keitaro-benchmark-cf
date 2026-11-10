// 通用弹层：800px 宽、居中、遮罩 40% 黑；Esc/遮罩关闭；初始焦点落在关闭按钮。
// M6.1 先给壳层动作（Status/Postback/黑白名单）用，M6.3/M6.4 复用到对象编辑器。
import { useRef, type ReactNode } from "react";
import { DialogDepth, useDialogLayer } from "../lib/dialog-layer";

import { Icon } from "./icons";

export default function Modal({
  title,
  children,
  onClose,
  width = 800,
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
  width?: 500 | 800;
}) {
  const closeRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const { depth, zIndex } = useDialogLayer(dialogRef, onClose, closeRef);

  return (
    <DialogDepth value={depth}>
      <div
        style={{ zIndex }}
        className="fixed inset-0 flex items-start justify-center overflow-y-auto bg-black/40 p-4 pt-16"
      >
        <div
          ref={dialogRef}
          tabIndex={-1}
          role="dialog"
          aria-modal="true"
          aria-label={title}
          className="w-full rounded-md bg-[var(--tc-surface)] shadow-xl"
          style={{ maxWidth: width }}
        >
          <header className="flex items-center justify-between border-b border-[var(--tc-border)] px-6 py-4">
            <h2 className="text-lg font-medium text-[var(--tc-text)]">{title}</h2>
            <div className="flex items-center gap-4">
              <span className="text-sm text-[var(--tc-link)]">Documentation</span>
              <button
                ref={closeRef}
                type="button"
                aria-label="关闭"
                onClick={onClose}
                className="rounded p-1 text-[var(--tc-muted)] hover:bg-[var(--tc-active)]"
              >
                <Icon name="close" width={20} height={20} />
              </button>
            </div>
          </header>
          <div className="px-6 py-5">{children}</div>
        </div>
      </div>
    </DialogDepth>
  );
}
