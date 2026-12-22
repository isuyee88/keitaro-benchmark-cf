import type { Data } from "@puckeditor/core";
import {
  modularContentSchema,
  type BlockDeviceVisibility,
  type LandingThemeId,
  type ModularBlock,
  type ModularBlockType,
  type ModularContent,
} from "../../../shared/landing-modular";

export interface PuckLandingBlockProps {
  id: string;
  enabled?: boolean;
  label?: string;
  deviceVisibility?: BlockDeviceVisibility;
  anchorId?: string;
  [key: string]: unknown;
}

export function modularContentToPuckData(content: ModularContent): Data {
  return {
    content: (content.blocks ?? []).map((block) => ({
      type: block.type,
      props: {
        ...block.props,
        id: block.id,
        enabled: block.enabled !== false,
        label: block.label ?? "",
        deviceVisibility: block.deviceVisibility ?? "all",
        anchorId: block.anchorId ?? "",
      },
    })),
    root: {
      props: {
        theme: content.theme,
      } as Record<string, unknown>,
    },
    zones: {},
  };
}

export function puckDataToModularContent(data: Partial<Data>, prev: ModularContent): ModularContent {
  const rawItems = Array.isArray(data.content) ? data.content : [];
  const blocks: ModularBlock[] = rawItems.map((item, idx) => {
    const type = item.type as ModularBlockType;
    const rawProps = (item.props ?? {}) as Record<string, unknown>;
    const { id, enabled, label, deviceVisibility, anchorId, ...restProps } = rawProps;
    const blockId = typeof id === "string" && id.trim() ? id : `blk_${type}_${idx + 1}`;
    const normalizedVis: BlockDeviceVisibility =
      deviceVisibility === "mobile" || deviceVisibility === "desktop" ? deviceVisibility : "all";
    return {
      id: blockId,
      type,
      enabled: enabled !== false,
      label: typeof label === "string" ? label : "",
      deviceVisibility: normalizedVis,
      anchorId: typeof anchorId === "string" ? anchorId.trim() : "",
      props: restProps,
    };
  });

  const rootTheme = (data.root as { props?: { theme?: LandingThemeId } } | undefined)?.props?.theme;

  return modularContentSchema.parse({
    ...prev,
    theme: rootTheme ?? prev.theme,
    blocks,
  });
}

export function countRoutingRules(routingJson: string): number {
  if (!routingJson.trim()) return 0;
  try {
    const parsed: unknown = JSON.parse(routingJson);
    return Array.isArray(parsed) ? parsed.length : 0;
  } catch {
    return 0;
  }
}

export type LandingContentMode = "rich" | "html" | "zip";

export function detectInitialLandingContentMode(modularContentJson: string, html: string): LandingContentMode {
  if (modularContentJson.trim()) return "rich";
  if (html.trim()) return "html";
  return "rich";
}
