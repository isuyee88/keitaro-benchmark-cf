/**
 * @module web/src/components/ModularCompliancePopover
 * Live ad-platform compliance audit badge & popover inside the Puck modular toolbar.
 * Uses DialogDepth / popupZIndex / useEscapeLayer so it never renders behind parent modals.
 */
import { useContext, useMemo, useState } from "react";
import { Badge, Button, Group, Popover, ScrollArea, Stack, Text } from "@mantine/core";
import type { ModularContent } from "../../../shared/landing-modular";
import { auditModularLandingCompliance, type ComplianceFinding } from "../../../shared/landing-presets";
import { DialogDepth, popupZIndex, useEscapeLayer } from "../lib/dialog-layer";

function FindingRow({ item }: { item: ComplianceFinding }) {
  const isBlocker = item.severity === "blocker";
  return (
    <div className="rounded border border-[var(--tc-border)] bg-[var(--tc-bg)] p-2.5 text-xs">
      <Group gap={6} mb={4}>
        <Badge size="xs" color={isBlocker ? "red" : "yellow"} variant="light">
          {isBlocker ? "阻断" : "建议"}
        </Badge>
        <Text size="xs" fw={600} c="var(--tc-text)">
          {item.code}
        </Text>
      </Group>
      <Text size="xs" c="var(--tc-text)" mb={2}>
        {item.message}
      </Text>
      <Text size="xs" c="dimmed">
        建议：{item.suggestion}
      </Text>
    </div>
  );
}

export default function ModularCompliancePopover({ content }: { content: ModularContent }) {
  const depth = useContext(DialogDepth);
  const [opened, setOpened] = useState(false);
  const report = useMemo(() => auditModularLandingCompliance(content), [content]);
  const blockers = report.blockers.length;
  const warnings = report.warnings.length;
  const color = blockers > 0 ? "red" : warnings > 0 ? "orange" : "teal";
  const label =
    blockers > 0
      ? `过审体检 ${report.score}分 · ${blockers}阻断`
      : warnings > 0
        ? `过审体检 ${report.score}分 · ${warnings}建议`
        : `过审体检 ${report.score}分 · 通过`;

  useEscapeLayer(() => setOpened(false), opened);

  return (
    <Popover
      opened={opened}
      onChange={setOpened}
      width={380}
      position="bottom-end"
      withArrow
      shadow="md"
      zIndex={popupZIndex(depth)}
      closeOnEscape={false}
    >
      <Popover.Target>
        <Button
          type="button"
          size="sm"
          variant="light"
          color={color}
          data-testid="modular-compliance-audit-btn"
          onClick={() => setOpened((o) => !o)}
        >
          {label}
        </Button>
      </Popover.Target>
      <Popover.Dropdown data-testid="modular-compliance-popover">
        <Stack gap="xs">
          <Group justify="space-between">
            <Text size="sm" fw={600}>
              广告过审合规体检 ({report.channel.toUpperCase()})
            </Text>
            <Badge size="sm" color={color} variant="filled">
              {report.score} / 100
            </Badge>
          </Group>
          {blockers === 0 && warnings === 0 ? (
            <Text size="xs" c="teal">
              已通过全部 {report.checksRun} 项过审检查（披露声明、合规页脚、无虚假稀缺文案等）。
            </Text>
          ) : (
            <ScrollArea.Autosize mah={320}>
              <Stack gap="xs">
                {report.blockers.map((item, idx) => (
                  <FindingRow key={`b-${item.code}-${idx}`} item={item} />
                ))}
                {report.warnings.map((item, idx) => (
                  <FindingRow key={`w-${item.code}-${idx}`} item={item} />
                ))}
              </Stack>
            </ScrollArea.Autosize>
          )}
        </Stack>
      </Popover.Dropdown>
    </Popover>
  );
}
