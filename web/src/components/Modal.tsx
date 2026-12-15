// 通用弹层：收敛至 Mantine 9 Modal 原语（#676 / #719），保留既有 {title, footer, width, onClose} 契约与 DialogDepth 栈语义以零破坏适配 16 个调用方。
import { useContext, useLayoutEffect, useRef, type ReactNode } from "react";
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
      <Box
        px={{ base: "md", sm: "lg" }}
        py={{ base: "md", sm: "lg" }}
        style={{ maxHeight: "calc(100dvh - 11rem)", overflowY: "auto", overscrollBehavior: "contain" }}
      >
        {children}
      </Box>
      {footer ? (
        <Box
          component="footer"
          px={{ base: "md", sm: "lg" }}
          py="sm"
          style={{ borderTop: "1px solid var(--tc-border)", background: "var(--tc-surface)" }}
        >
          {footer}
        </Box>
      ) : null}
    </DialogDepth>
  );
}

export default function Modal({
  title,
  children,
  footer,
  onClose,
  width = 800,
}: {
  title: string;
  children: ReactNode;
  footer?: ReactNode;
  onClose: () => void;
  width?: 500 | 800;
}) {
  const { t } = useTranslation();
  const depth = useContext(DialogDepth) + 1;

  return (
    <MantineModal
      opened
      onClose={onClose}
      title={title}
      size={width}
      centered
      zIndex={layerZIndex(depth)}
      lockScroll={depth === 1}
      // #1545：Esc 统一由 dialog-layer 栈顶独占（ModalLayer 的 useDialogLayer），
      // 关闭 Mantine 自带 capture listener，避免它早于栈注册时抢关外层/嵌套浮层。
      closeOnEscape={false}
      trapFocus
      returnFocus
      closeButtonProps={{ "aria-label": t("common.close", { defaultValue: "Close" }) }}
      styles={{
        header: { borderBottom: "1px solid var(--tc-border)", background: "var(--tc-surface)" },
        title: { fontWeight: 500, fontSize: "1.125rem", color: "var(--tc-text)" },
        body: { padding: 0, background: "var(--tc-surface)" },
        content: { border: "1px solid var(--tc-border)", background: "var(--tc-surface)" },
      }}
    >
      <ModalLayer footer={footer} onClose={onClose}>
        {children}
      </ModalLayer>
    </MantineModal>
  );
}
