// 通用弹层：收敛至 Mantine 9 Modal 原语（#676 / #719），保留既有 {title, footer, width, onClose} 契约以零破坏适配 16 个调用方。
import { type ReactNode } from "react";
import { Box, Modal as MantineModal } from "@mantine/core";
import { useTranslation } from "react-i18next";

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

  return (
    <MantineModal
      opened
      onClose={onClose}
      title={title}
      size={width}
      centered
      closeButtonProps={{ "aria-label": t("_24") }}
      styles={{
        header: { borderBottom: "1px solid var(--tc-border)", background: "var(--tc-surface)" },
        title: { fontWeight: 500, fontSize: "1.125rem", color: "var(--tc-text)" },
        body: { padding: 0, background: "var(--tc-surface)" },
        content: { border: "1px solid var(--tc-border)", background: "var(--tc-surface)" },
      }}
    >
      <Box px={{ base: "md", sm: "lg" }} py={{ base: "md", sm: "lg" }}>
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
    </MantineModal>
  );
}
