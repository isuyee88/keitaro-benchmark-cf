// 通用弹层：收敛至 Mantine 9 Modal 原语（#676 / #719），保留既有 {title, footer, width, onClose} 契约与 DialogDepth 栈语义以零破坏适配 16 个调用方。
// #1545：header/body/footer 使用纵向 flex 布局，footer 固定在滚动体之外（短视口常驻）；
// closeDisabled 让调用方在 mutation 进行中阻止 Esc / X / 遮罩关闭（F-MODAL-05/08）。
import { useCallback, useContext, useLayoutEffect, useRef, type ReactNode } from "react";
import { Box, Modal as MantineModal } from "@mantine/core";
import { useTranslation } from "react-i18next";
import { DialogDepth, layerZIndex, useDialogLayer } from "../lib/dialog-layer";

function ModalLayer({ children, footer, onClose }: { children: ReactNode; footer?: ReactNode; onClose: () => void }) {
  const anchorRef = useRef<HTMLSpanElement>(null);
  const dialogRef = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    dialogRef.current = anchorRef.current?.closest<HTMLElement>('[role="dialog"]') ?? null;
  });
  const { depth } = useDialogLayer(dialogRef, onClose);

  return (
    <DialogDepth value={depth}>
      <span ref={anchorRef} className="hidden" aria-hidden="true" />
      <div style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0 }}>
        <Box
          data-testid="modal-body"
          px={{ base: "md", sm: "lg" }}
          py={{ base: "md", sm: "lg" }}
          style={{ flex: 1, minHeight: 0, overflowY: "auto", overscrollBehavior: "contain" }}
        >
          {children}
        </Box>
        {footer ? (
          <Box
            component="footer"
            data-testid="modal-footer"
            px={{ base: "md", sm: "lg" }}
            py="sm"
            style={{
              flexShrink: 0,
              borderTop: "1px solid var(--tc-border)",
              background: "var(--tc-surface)",
            }}
          >
            {footer}
          </Box>
        ) : null}
      </div>
    </DialogDepth>
  );
}

export default function Modal({
  title,
  children,
  footer,
  onClose,
  width = 800,
  closeDisabled = false,
}: {
  title: string;
  children: ReactNode;
  footer?: ReactNode;
  onClose: () => void;
  /** 500 / 800 为既有预设；也允许显式像素宽度（如 MAB 720），保持各调用方既有视觉宽度。 */
  width?: number;
  /** mutation/save 进行中：忽略 Esc / X / 遮罩 / 外部点击，避免隐藏进行中的结果。 */
  closeDisabled?: boolean;
}) {
  const { t } = useTranslation();
  const depth = useContext(DialogDepth) + 1;
  const requestClose = useCallback(() => {
    if (!closeDisabled) onClose();
  }, [closeDisabled, onClose]);

  return (
    <MantineModal
      opened
      onClose={requestClose}
      title={title}
      size={width}
      centered
      zIndex={layerZIndex(depth)}
      lockScroll={depth === 1}
      // #1545：Esc 统一由 dialog-layer 栈顶独占（ModalLayer 的 useDialogLayer），
      // 关闭 Mantine 自带 capture listener，避免它早于栈注册时抢关外层/嵌套浮层。
      closeOnEscape={false}
      closeOnClickOutside={!closeDisabled}
      trapFocus
      returnFocus
      closeButtonProps={{
        "aria-label": t("common.close", { defaultValue: "Close" }),
        "aria-disabled": closeDisabled || undefined,
      }}
      styles={{
        header: {
          borderBottom: "1px solid var(--tc-border)",
          background: "var(--tc-surface)",
          flexShrink: 0,
        },
        title: { fontWeight: 500, fontSize: "1.125rem", color: "var(--tc-text)" },
        body: {
          padding: 0,
          background: "var(--tc-surface)",
          display: "flex",
          flexDirection: "column",
          flex: 1,
          minHeight: 0,
          overflow: "hidden",
        },
        content: {
          border: "1px solid var(--tc-border)",
          background: "var(--tc-surface)",
          display: "flex",
          flexDirection: "column",
          maxHeight: "calc(100dvh - 2rem)",
          overflow: "hidden",
        },
      }}
    >
      <ModalLayer footer={footer} onClose={requestClose}>
        {children}
      </ModalLayer>
    </MantineModal>
  );
}
