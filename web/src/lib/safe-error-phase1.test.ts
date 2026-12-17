// #1185 / #1644 安全错误文案 Phase-1 源码守卫 + 剩余 raw `.message` 站点清单。
// 只迁移了 4 个首批组件（+ 同文件 SaveTemplateModal 的保存错误）；其余站点登记在此清单，
// 后续按 #1644 分批迁移，避免一次性大改。新增/消除站点时同步更新本清单。
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const read = (relative: string) => readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8");
const exists = (relative: string) => existsSync(fileURLToPath(new URL(relative, import.meta.url)));

const MIGRATED_PHASE1 = {
  "components/CampaignOfferPoolCard.tsx": [
    "offerPool.loadFailedTitle",
    "offerPool.saveFailed",
    "offerPool.saveConflict",
  ],
  "components/PostbackModal.tsx": ["postback.loadFailedTitle", "postback.saveFailed", "postback.saveConflict"],
  "components/CampaignMabDialog.tsx": ["mab.loadFailedTitle", "mab.applyFailedMessage", "mab.applyConflict"],
  "components/SimulateTrafficModal.tsx": ["simulate.failed", "simulate.invalid", "SimulateInputError"],
} as const;

/**
 * 仍未迁移的 raw `.message` 用户可见站点（#1644 剩余清单，2026-12-17 盘点）。
 * 仅登记组件/页面中会把 `error.message` 展示给用户的文件；lib 层内部转换与
 * 仅用于日志/校验路径的 `.message` 不计入。
 */
export const REMAINING_RAW_MESSAGE_SITES = [
  "components/BlackWhiteListsModal.tsx",
  "components/CampaignTrackingLink.tsx",
  "components/FlowAttachDialog.tsx",
  "components/FlowFavouriteButton.tsx",
  "components/FlowFavouriteInsert.tsx",
  "components/FlowMonitoringPanel.tsx",
  "components/LandingSimulatorDrawer.tsx",
  "components/NetworkConnectorPanel.tsx",
  "components/NetworkPostbackKey.tsx",
  "components/OutboundTrackingBuilder.tsx",
  "components/R2MediaPickerModal.tsx",
  "components/RelationSelect.tsx",
  "components/ReportRowActions.tsx",
  "components/SourceCostConnectorPanel.tsx",
  "components/StatusModal.tsx",
  "components/entity-list/EntityRowActions.tsx",
  "components/entity-list/useEntityBulkActions.ts",
  "components/entity-list/useEntityExtraActions.ts",
  "components/entity-list/useEntityRowAndIoActions.ts",
  "components/entity-list/useOfferDomainReplace.ts",
  "pages/EntityEditor.tsx",
  "pages/Users.tsx",
  "pages/maintenance/Archive.tsx",
  "pages/entity-editor/CampaignEditorSection.tsx",
  "pages/entity-editor/CampaignFlowsPanel.tsx",
  "pages/entity-editor/CampaignTrackingPanel.tsx",
  "pages/entity-editor/EntityFieldControl.tsx",
  "pages/entity-editor/FlowSpecialFields.tsx",
  "pages/entity-editor/FullpageEditorSection.tsx",
  "pages/entity-editor/LandingEditorSection.tsx",
  "pages/entity-editor/LandingHelpers.tsx",
  "pages/entity-editor/StandardEditorSection.tsx",
  "pages/entity-editor/editorValidation.ts",
] as const;

describe("#1185 安全错误 Phase-1 迁移守卫", () => {
  for (const [file, tokens] of Object.entries(MIGRATED_PHASE1)) {
    it(`${file}：不再回显上游 raw .message，并保留安全文案与可操作 400/409`, () => {
      // Offer 池的错误分类已拆到 lib/campaign-offer-pool.ts（纯逻辑 + 单测）；文案/结构仍在组件内。
      const source =
        file === "components/CampaignOfferPoolCard.tsx"
          ? `${read(`../${file}`)}\n${read("./campaign-offer-pool.ts")}`
          : read(`../${file}`);
      expect(source).not.toMatch(/\([^)]* as Error\)\.message/);
      // SimulateTrafficModal 的 `run.error.message` 仅用于本地 parseParameters 校验错误（安全、可操作）；
      // 上游错误通过 `instanceof SimulateInputError` 分支隔离。
      const upstreamMessageAccess = source.replaceAll("run.error.message", "");
      expect(upstreamMessageAccess).not.toMatch(/\b(?:e|error|err|preview\.error)\.message\b/);
      for (const token of tokens) expect(source, `${file} missing ${token}`).toContain(token);
    });
  }

  it("同文件 SaveTemplateModal 保存错误（ModularSettingsPanels）改为安全文案", () => {
    const source = read("../components/ModularSettingsPanels.tsx");
    expect(source).toContain("landingModular.saveTemplateFailed");
    expect(source).not.toContain("e instanceof Error ? e.message");
  });

  it("剩余 raw .message 清单中的文件均存在，且不会与已迁移集重合", () => {
    expect(REMAINING_RAW_MESSAGE_SITES.length).toBeGreaterThan(0);
    for (const file of REMAINING_RAW_MESSAGE_SITES) {
      expect(exists(`../${file}`), `stale inventory entry: ${file}`).toBe(true);
      expect(Object.keys(MIGRATED_PHASE1)).not.toContain(file);
    }
  });

  it("4 个首批组件仍保留既有 testid（安全化未改交互契约）", () => {
    expect(read("../components/CampaignOfferPoolCard.tsx")).toContain('data-testid="campaign-offer-pool-drawer"');
    expect(read("../components/CampaignOfferPoolCard.tsx")).toContain('data-testid="save-offer-pool-btn"');
    expect(read("../components/PostbackModal.tsx")).toContain('data-testid="postback-panel"');
    expect(read("../components/CampaignMabDialog.tsx")).toContain('data-testid="campaign-mab-apply"');
    expect(read("../components/SimulateTrafficModal.tsx")).toContain('data-testid="simulate-result"');
  });
});
