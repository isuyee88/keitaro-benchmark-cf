/**
 * @module web/src/components/TcDetailDrawer
 * Right-side detail drawer for long records (#1641 Step 4: click / conversion log details).
 *
 * Layering, focus, Escape and scroll-lock stay owned by `web/src/lib/dialog-layer.ts`:
 * - `useDialogLayer` registers this drawer as the dialog stack layer: only the top layer owns
 *   Escape, Tab is trapped inside, and focus returns to the trigger when it closes;
 * - `closeOnEscape={false}` disables Mantine's own capture listener so the stack owns Escape;
 * - `layerZIndex(depth)` + `DialogDepth` keep nested popovers/selects above the drawer;
 * - `lockScroll={depth === 1}` locks background scroll only for the outermost dialog.
 *
 * Geometry: right-side sheet capped at 480px; at a 390px viewport it is 374px wide (1rem gutter),
 * preserving the `e2e/log-details.spec.ts` geometry contract (340 <= clientWidth <= 374, <= 390).
 */
import { useContext, useLayoutEffect, useRef, type CSSProperties, type ReactNode } from "react";
import { Box, Drawer } from "@mantine/core";
import { useTranslation } from "react-i18next";
import { DialogDepth, layerZIndex, useDialogLayer } from "../lib/dialog-layer";

/** 桌面 480px；窄屏保留 1rem 侧边距（390 视口 → 374px，满足 log-details e2e 几何契约）。 */
export const DETAIL_DRAWER_SIZE = "min(480px, calc(100vw - 1rem))";

/** 详情内容在 drawer body 内独立滚动（标题栏常驻），长值强制换行避免横向溢出。 */
const BODY_STYLE: CSSProperties = {
  flex: 1,
  minHeight: 0,
  overflowY: "auto",
  overscrollBehavior: "contain",
  overflowWrap: "anywhere",
};

const HEADER_STYLE: CSSProperties = {
  flexShrink: 0,
  borderBottom: "1px solid var(--tc-border)",
  background: "var(--tc-surface)",
};

const TITLE_STYLE: CSSProperties = {
  fontWeight: 500,
  fontSize: "1.125rem",
  color: "var(--tc-text)",
};

const DRAWER_BODY_STYLE: CSSProperties = {
  padding: 0,
  background: "var(--tc-surface)",
  display: "flex",
  flexDirection: "column",
  flex: 1,
  minHeight: 0,
  overflow: "hidden",
};

const DRAWER_CONTENT_STYLE: CSSProperties = {
  borderLeft: "1px solid var(--tc-border)",
  background: "var(--tc-surface)",
  display: "flex",
  flexDirection: "column",
  height: "100dvh",
  maxHeight: "100dvh",
  overflow: "hidden",
};

/**
 * Registers a right-side Mantine Drawer's `role="dialog"` container on the shared dialog stack
 * and provides its depth to nested popups/selects/confirm dialogs. Exported so other drawers
 * (Offer pool, modular settings) share the exact same Escape/focus/z-index ownership as
 * `TcDetailDrawer` without inheriting the detail sheet's 480px geometry.
 */
export function DrawerLayer({ children, onClose }: { children: ReactNode; onClose: () => void }) {
  const anchorRef = useRef<HTMLSpanElement>(null);
  const dialogRef = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    dialogRef.current = anchorRef.current?.closest<HTMLElement>('[role="dialog"]') ?? null;
  });
  const { depth } = useDialogLayer(dialogRef, onClose);
  return (
    <DialogDepth value={depth}>
      <span ref={anchorRef} className="hidden" aria-hidden="true" />
      {children}
    </DialogDepth>
  );
}

/** Right-side Mantine Drawer with the project's dialog-layer contract, shared by detail views. */
export default function TcDetailDrawer({
  title,
  onClose,
  footer,
  size = DETAIL_DRAWER_SIZE,
  children,
}: {
  title: string;
  onClose: () => void;
  footer?: ReactNode;
  size?: string | number;
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  const depth = useContext(DialogDepth) + 1;
  return (
    <Drawer
      opened
      onClose={onClose}
      position="right"
      size={size}
      title={title}
      zIndex={layerZIndex(depth)}
      // 只有最外层 dialog 锁背景滚动；嵌套详情抽屉由外层 Modal/Drawer 负责。
      lockScroll={depth === 1}
      // Esc 统一由 dialog-layer 栈顶独占（DrawerLayer 的 useDialogLayer），避免 Mantine
      // 自带 capture listener 抢关外层或嵌套浮层。
      closeOnEscape={false}
      closeOnClickOutside
      trapFocus
      returnFocus
      closeButtonProps={{ "aria-label": t("common.close", { defaultValue: "Close" }) }}
      styles={{
        header: HEADER_STYLE,
        title: TITLE_STYLE,
        body: DRAWER_BODY_STYLE,
        content: DRAWER_CONTENT_STYLE,
      }}
    >
      <DrawerLayer onClose={onClose}>
        <Box
          data-testid="detail-drawer-body"
          px={{ base: "md", sm: "lg" }}
          py={{ base: "md", sm: "lg" }}
          style={BODY_STYLE}
        >
          {children}
        </Box>
        {footer ? (
          <Box
            data-testid="detail-drawer-footer"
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
      </DrawerLayer>
    </Drawer>
  );
}
