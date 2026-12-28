/**
 * @module web/src/components/ModularLivePreviewModal
 * Real-time WYSIWYG Desktop (100%) / Mobile (390px) preview modal for Puck modular landings.
 * Integrates with DialogDepth / layerZIndex / useEscapeLayer and StackedSelect for safe modal nesting.
 */
import { useContext, useMemo, useState } from "react";
import { Badge, Group, Modal, SegmentedControl, Stack, Text } from "@mantine/core";
import type { LandingThemeId, ModularContent } from "../../../shared/landing-modular";
import { THEME_CATALOG } from "../../../shared/landing-presets";
import { DialogDepth, layerZIndex, useEscapeLayer } from "../lib/dialog-layer";
import { buildModularPreviewHtml } from "../lib/modular-preview-html";
import StackedSelect from "./StackedSelect";

interface ModularLivePreviewModalProps {
  opened: boolean;
  onClose: () => void;
  content: ModularContent;
  onChangeTheme: (theme: LandingThemeId) => void;
}

export default function ModularLivePreviewModal({
  opened,
  onClose,
  content,
  onChangeTheme,
}: ModularLivePreviewModalProps) {
  const depth = useContext(DialogDepth) + 1;
  const [viewport, setViewport] = useState<"desktop" | "mobile">("desktop");
  const html = useMemo(() => (opened ? buildModularPreviewHtml(content, "Live Preview") : ""), [opened, content]);

  useEscapeLayer(onClose, opened);

  return (
    <Modal
      opened={opened}
      onClose={onClose}
      size="90%"
      centered
      zIndex={layerZIndex(depth)}
      closeOnEscape={false}
      trapFocus
      returnFocus
      lockScroll={depth === 1}
      closeButtonProps={{ "aria-label": "关闭预览" }}
      data-testid="modular-live-preview-modal"
      title={
        <Group gap="sm" wrap="wrap">
          <Text fw={600} size="sm">
            实时真机预览 (所见即所得)
          </Text>
          <Badge size="xs" variant="light" color="teal">
            免保存实时渲染
          </Badge>
        </Group>
      }
    >
      <DialogDepth.Provider value={depth}>
        <Stack gap="sm">
          <Group justify="space-between" wrap="wrap" gap="xs">
            <SegmentedControl
              size="sm"
              data-testid="modular-preview-viewport-toggle"
              value={viewport}
              onChange={(val) => setViewport(val === "mobile" ? "mobile" : "desktop")}
              data={[
                { value: "desktop", label: "桌面端 (Desktop)" },
                { value: "mobile", label: "手机端 (390px)" },
              ]}
            />
            <StackedSelect
              size="sm"
              w={240}
              aria-label="切换预览皮肤"
              data-testid="modular-preview-theme-select"
              value={content.theme}
              onChange={(val) => val && onChangeTheme(val as LandingThemeId)}
              data={THEME_CATALOG.map((th) => ({ value: th.id, label: `${th.name} (${th.channel.toUpperCase()})` }))}
            />
          </Group>

          <div className="flex justify-center overflow-auto rounded-md border border-[var(--tc-border)] bg-[var(--tc-bg)] p-3">
            <iframe
              title="Modular Landing Live Preview"
              data-testid="modular-live-preview-iframe"
              srcDoc={html}
              sandbox="allow-scripts"
              style={{
                width: viewport === "mobile" ? 390 : "100%",
                height: "70vh",
                minHeight: 520,
                border: viewport === "mobile" ? "6px solid var(--tc-border)" : "1px solid var(--tc-border)",
                borderRadius: viewport === "mobile" ? 24 : 8,
                background: "#ffffff",
                transition: "width 180ms ease",
              }}
            />
          </div>
        </Stack>
      </DialogDepth.Provider>
    </Modal>
  );
}
