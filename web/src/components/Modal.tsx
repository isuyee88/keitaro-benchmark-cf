// 通用弹层：800px 宽、居中、遮罩 40% 黑；Esc/遮罩关闭；初始焦点落在关闭按钮。
// M6.1 先给壳层动作（Status/Postback/黑白名单）用，M6.3/M6.4 复用到对象编辑器。
import { useRef, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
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
  const { t } = useTranslation();
  const closeRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const { depth, zIndex } = useDialogLayer(dialogRef, onClose, closeRef);

  return (
    <DialogDepth value={depth}>
      <div
        style={{ zIndex }}
        className="fixed inset-0 flex items-center justify-center overflow-y-auto bg-black/40 p-2 sm:items-start sm:p-4 sm:pt-12"
        onClick={(event) => {
          if (event.target === event.currentTarget) onClose();
        }}
      >
        <div
          ref={dialogRef}
          tabIndex={-1}
          role="dialog"
          aria-modal="true"
          aria-label={title}
          className="flex max-h-[calc(100dvh-1rem)] w-full flex-col rounded-md bg-[var(--tc-surface)] shadow-xl sm:max-h-[calc(100dvh-4rem)]"
          style={{ maxWidth: width }}
        >
          <header className="flex shrink-0 items-center justify-between border-b border-[var(--tc-border)] px-6 py-4">
            <h2 className="text-lg font-medium text-[var(--tc-text)]">{title}</h2>
            <button
              ref={closeRef}
              type="button"
              aria-label={t("_24")}
              onClick={onClose}
              className="rounded p-1 text-[var(--tc-muted)] hover:bg-[var(--tc-active)]"
            >
              <Icon name="close" width={20} height={20} />
            </button>
          </header>
          <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">{children}</div>
        </div>
      </div>
    </DialogDepth>
  );
}
