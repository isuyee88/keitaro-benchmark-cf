import { useMemo } from "react";
import { Puck, type Config, type Data } from "@puckeditor/core";
import "@puckeditor/core/no-external.css";
import type { LandingThemeId } from "../../../shared/landing-modular";
import { THEME_CATALOG } from "../../../shared/landing-presets";
import { useResolvedTheme } from "../lib/theme";
import { buildFaqAccordionBlock, buildMethodologyAuthorBlock } from "./puck-block-affiliate";
import {
  buildComparisonTableBlock,
  buildHeroBlock,
  buildOfferBoxBlock,
  buildTopListBlock,
  buildTrustHeaderBlock,
} from "./puck-block-sections-a";
import {
  buildComplianceFooterBlock,
  buildQuizBlock,
  buildRichMediaBlock,
  buildSocialProofBlock,
  buildVersusBoxBlock,
} from "./puck-block-sections-b";
import { buildSmartFormBlock } from "./puck-block-smart-form";

interface PuckEditorProps {
  puckKey: number;
  data: Data;
  theme: LandingThemeId;
  onChangeData: (nextData: Data) => void;
  onPickImage: (applyUrl: (url: string) => void) => void;
}

function createPuckConfig(accent: string, onPickImage: (applyUrl: (url: string) => void) => void): Config {
  return {
    categories: {
      首屏与信任: { components: ["trust_header", "hero", "methodology_author", "offer_box"] },
      榜单与对比: { components: ["top_list", "comparison_table", "versus_box"] },
      内容与互动: { components: ["rich_media", "quiz", "smart_form", "social_proof", "faq_accordion"] },
      合规与页脚: { components: ["compliance_footer"] },
    },
    components: {
      trust_header: buildTrustHeaderBlock(accent),
      hero: buildHeroBlock(accent, onPickImage),
      methodology_author: buildMethodologyAuthorBlock(accent),
      offer_box: buildOfferBoxBlock(accent, onPickImage),
      top_list: buildTopListBlock(accent),
      comparison_table: buildComparisonTableBlock(accent),
      versus_box: buildVersusBoxBlock(accent),
      rich_media: buildRichMediaBlock(accent),
      quiz: buildQuizBlock(accent),
      smart_form: buildSmartFormBlock(accent),
      social_proof: buildSocialProofBlock(accent),
      faq_accordion: buildFaqAccordionBlock(accent),
      compliance_footer: buildComplianceFooterBlock(accent),
    },
  };
}

export default function PuckModularEditor({ puckKey, data, theme, onChangeData, onPickImage }: PuckEditorProps) {
  const resolvedTheme = useResolvedTheme();
  const accent = THEME_CATALOG.find((t) => t.id === theme)?.accentColor ?? "#009755";
  const config = useMemo(() => createPuckConfig(accent, onPickImage), [accent, onPickImage]);

  return (
    <div
      data-testid="puck-editor-shell"
      data-puck-theme={resolvedTheme}
      style={{ colorScheme: resolvedTheme }}
      className="overflow-hidden rounded-md border border-[var(--tc-border)] bg-[var(--tc-surface)] text-[var(--tc-text)]"
    >
      <Puck
        key={puckKey}
        config={config}
        data={data}
        height="680px"
        iframe={{ enabled: false }}
        onChange={onChangeData}
        overrides={{
          header: () => <></>,
        }}
      />
    </div>
  );
}
