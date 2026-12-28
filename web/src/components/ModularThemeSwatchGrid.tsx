/**
 * @module web/src/components/ModularThemeSwatchGrid
 * Visual 2-column theme swatch selector replacing the plain text dropdown in ModularSettingsDrawer.
 */
import { Badge, Group, Text, UnstyledButton } from "@mantine/core";
import type { LandingThemeId } from "../../../shared/landing-modular";
import { THEME_CATALOG } from "../../../shared/landing-presets";

const THEME_PREVIEW_COLORS: Record<LandingThemeId, { bg: string; card: string; badge: string }> = {
  "rehub-green": { bg: "#f4f7f6", card: "#ffffff", badge: "#dc2626" },
  "repick-corner": { bg: "#fff8fa", card: "#ffffff", badge: "#f59e0b" },
  "versus-battle": { bg: "#eef2f7", card: "#ffffff", badge: "#0f172a" },
  "coupon-hub": { bg: "#fff8f1", card: "#ffffff", badge: "#dc2626" },
  "editorial-presell": { bg: "#faf8f4", card: "#ffffff", badge: "#115e59" },
  "dark-fintech": { bg: "#070b14", card: "#111827", badge: "#f59e0b" },
  "minimal-bridge": { bg: "#f8fafc", card: "#ffffff", badge: "#334155" },
  "mobile-app": { bg: "#f4f1ff", card: "#ffffff", badge: "#db2777" },
};

export default function ModularThemeSwatchGrid({
  value,
  onChange,
}: {
  value: LandingThemeId;
  onChange: (theme: LandingThemeId) => void;
}) {
  return (
    <div data-testid="modular-theme-swatch-grid" className="space-y-1.5">
      <Text size="sm" fw={500}>
        视觉风格皮肤 (Theme Skin)
      </Text>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {THEME_CATALOG.map((th) => {
          const active = th.id === value;
          const colors = THEME_PREVIEW_COLORS[th.id];
          return (
            <UnstyledButton
              key={th.id}
              type="button"
              aria-pressed={active}
              data-testid={`modular-theme-swatch-${th.id}`}
              onClick={() => onChange(th.id)}
              style={{
                minHeight: 44,
                border: active ? `2px solid ${th.accentColor}` : "1px solid var(--tc-border)",
                background: "var(--tc-surface)",
                borderRadius: 8,
                padding: 10,
                textAlign: "left",
                transition: "border-color 140ms ease",
              }}
            >
              <div
                className="mb-2 flex items-center justify-between rounded px-2 py-1.5"
                style={{ background: colors.bg, border: "1px solid rgba(128,128,128,0.2)" }}
              >
                <span
                  className="inline-block h-3 w-12 rounded-sm"
                  style={{ background: colors.card, border: "1px solid rgba(128,128,128,0.25)" }}
                />
                <Group gap={4}>
                  <span className="inline-block h-3 w-3 rounded-full" style={{ background: colors.badge }} />
                  <span className="inline-block h-3 w-7 rounded-sm" style={{ background: th.accentColor }} />
                </Group>
              </div>
              <Group justify="space-between" gap={4} mb={2}>
                <Text size="xs" fw={600} lineClamp={1}>
                  {th.name}
                </Text>
                <Badge size="xs" variant={active ? "filled" : "light"} color={active ? "teal" : "gray"}>
                  {th.channel.toUpperCase()}
                </Badge>
              </Group>
              <Text size="xs" c="dimmed" lineClamp={2}>
                {th.description}
              </Text>
            </UnstyledButton>
          );
        })}
      </div>
    </div>
  );
}
