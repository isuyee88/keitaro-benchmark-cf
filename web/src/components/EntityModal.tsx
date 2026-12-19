// EntityModal.tsx —— #881 Phase2：实体编辑「浮层」收敛为共享 Mantine Modal 子组件。
// 承接 EntityEditor 里被重复书写的手写 MantineModal.Root 脚手架（Create Flow 内联弹层 / 回退 entity-modal），
// 统一 Overlay/Content 的 flex 布局、role/aria、zIndex 与 DialogDepth 栈语义，布局与 data-testid 契约保持不变。
import { type ReactNode, type Ref } from "react";
import { Drawer as MantineDrawer, Modal as MantineModal } from "@mantine/core";
import { DialogDepth, layerZIndex } from "../lib/dialog-layer";

export interface EntityModalProps {
  open: boolean;
  onClose: () => void;
  /** 缺省按 --z-modal + dialogDepth * 10 计算；调用方显式传入时以传入值为准。 */
  zIndex?: number;
  dialogDepth: number;
  /**
   * 背景滚动锁。默认开启：react-remove-scroll 以 lockStack 支持嵌套锁，
   * 顶层 EntityModal 关闭后不会误解锁下层；需要自行管理背景滚动的场景可显式传 false。
   */
  lockScroll?: boolean;
  size?: number | string;
  /** 浮层形态：默认居中/顶部 Modal；传入 `"drawer"` 时渲染右侧宽抽屉，保留背后上下文可见。 */
  variant?: "modal" | "drawer";
  centered?: boolean;
  yOffset?: string;
  xOffset?: string;
  transitionProps?: Record<string, unknown>;
  ariaLabel: string;
  dialogRef?: Ref<HTMLDivElement>;
  /** 回退 entity-modal 的遮罩 testid 契约。 */
  overlayTestId?: string;
  /** 回退 entity-modal 的内容 testid 契约。 */
  contentTestId?: string;
  children: ReactNode;
}

function EntityDrawerShell({
  onClose,
  zIndex,
  dialogDepth,
  lockScroll,
  size,
  transitionProps,
  ariaLabel,
  dialogRef,
  overlayTestId,
  contentTestId,
  children,
}: Omit<EntityModalProps, "open" | "variant" | "centered" | "yOffset" | "xOffset">) {
  return (
    <MantineDrawer.Root
      opened
      onClose={onClose}
      position="right"
      size={size}
      padding={0}
      transitionProps={transitionProps}
      zIndex={zIndex ?? layerZIndex(dialogDepth)}
      lockScroll={lockScroll}
      closeOnEscape={false}
      trapFocus
      returnFocus
    >
      <MantineDrawer.Overlay backgroundOpacity={0.35} onClick={onClose} data-testid={overlayTestId} />
      <MantineDrawer.Content
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={ariaLabel}
        onClick={(e) => e.stopPropagation()}
        style={{
          display: "flex",
          flexDirection: "column",
          height: "100dvh",
          maxHeight: "100dvh",
          overflow: "hidden",
        }}
        className="max-w-full border-l border-[var(--tc-border)] bg-[var(--tc-surface)] shadow-xl"
        data-testid={contentTestId}
      >
        {children}
      </MantineDrawer.Content>
    </MantineDrawer.Root>
  );
}

/**
 * 实体编辑器共用的浮层骨架。只收敛 Modal/Drawer 脚手架本身；内容（header/tabs/body/footer）由调用方作为 children 传入，
 * 保持既有 tc-btn 等布局文案语义不变。Overlay 点击走 onClose；Content 阻止冒泡，role=dialog + aria-modal 保持键盘可达。
 */
export default function EntityModal({
  open,
  onClose,
  zIndex,
  dialogDepth,
  lockScroll = true,
  size = 800,
  variant = "modal",
  centered = false,
  yOffset,
  xOffset,
  transitionProps,
  ariaLabel,
  dialogRef,
  overlayTestId,
  contentTestId,
  children,
}: EntityModalProps) {
  if (!open) return null;
  if (variant === "drawer") {
    return (
      <DialogDepth value={dialogDepth}>
        <EntityDrawerShell
          onClose={onClose}
          zIndex={zIndex}
          dialogDepth={dialogDepth}
          lockScroll={lockScroll}
          size={size}
          transitionProps={transitionProps}
          ariaLabel={ariaLabel}
          dialogRef={dialogRef}
          overlayTestId={overlayTestId}
          contentTestId={contentTestId}
        >
          {children}
        </EntityDrawerShell>
      </DialogDepth>
    );
  }
  return (
    <DialogDepth value={dialogDepth}>
      <MantineModal.Root
        opened
        onClose={onClose}
        size={size}
        padding={0}
        centered={centered}
        yOffset={yOffset}
        xOffset={xOffset}
        transitionProps={transitionProps}
        zIndex={zIndex ?? layerZIndex(dialogDepth)}
        lockScroll={lockScroll}
        // #1545：Esc 由调用方（EntityEditor 的 useDialogLayer）独占；此处保持关闭，避免双重关闭。
        closeOnEscape={false}
        trapFocus
        returnFocus
      >
        <MantineModal.Overlay backgroundOpacity={0.4} onClick={onClose} data-testid={overlayTestId} />
        <MantineModal.Content
          ref={dialogRef}
          tabIndex={-1}
          role="dialog"
          aria-modal="true"
          aria-label={ariaLabel}
          onClick={(e) => e.stopPropagation()}
          style={{
            display: "flex",
            flexDirection: "column",
            maxHeight: "calc(100dvh - 1rem)",
            overflow: "hidden",
          }}
          className="max-w-full rounded-md border border-[var(--tc-border)] bg-[var(--tc-surface)] shadow-xl"
          data-testid={contentTestId}
        >
          {children}
        </MantineModal.Content>
      </MantineModal.Root>
    </DialogDepth>
  );
}
