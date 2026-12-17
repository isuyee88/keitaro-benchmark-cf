/**
 * @module web/src/lib/landing-workspace-layout
 * Pure state-transition helpers for the Landing Page editor's mutually exclusive layout:
 * - Top dual-panel (Basic Settings + Rules & Routing) and bottom Rich Media (Puck) editor
 *   collapse/expand in mutual exclusion so the Puck canvas is never squished.
 * - Compact HTML source and Template/ZIP upload tabs are unaffected by mutual exclusion.
 */

export type LandingContentTab = "rich" | "html" | "template";

export interface LandingWorkspaceLayoutState {
  /** Whether the top dual-panel (Basic Settings + Rules & Routing) is collapsed. */
  topCollapsed: boolean;
  /** Whether the bottom Rich Media (Puck) panel is collapsed. */
  richCollapsed: boolean;
}

/** Mutual exclusion applies only when editing a Local landing page in the Rich Media (Puck) tab. */
export function isRichMutexActive(activeTab: LandingContentTab, isLocal: boolean): boolean {
  return isLocal && activeTab === "rich";
}

/** Toggle or explicitly set the top dual-panel collapse state, syncing the rich-media panel when in mutex mode. */
export function transitionTopPanel(
  current: LandingWorkspaceLayoutState,
  nextTopCollapsed: boolean,
  activeTab: LandingContentTab,
  isLocal: boolean,
): LandingWorkspaceLayoutState {
  if (!isRichMutexActive(activeTab, isLocal)) {
    return { topCollapsed: nextTopCollapsed, richCollapsed: false };
  }
  return {
    topCollapsed: nextTopCollapsed,
    richCollapsed: !nextTopCollapsed,
  };
}

/** Focusing or clicking the bottom Rich Media (Puck) workspace expands it and auto-collapses the top dual-panel. */
export function transitionFocusRichMedia(): LandingWorkspaceLayoutState {
  return {
    topCollapsed: true,
    richCollapsed: false,
  };
}

/** Switching bottom content tabs: Rich auto-collapses top for full canvas height; HTML/ZIP stay lightweight & independent. */
export function transitionSelectContentTab(
  current: LandingWorkspaceLayoutState,
  nextTab: LandingContentTab,
  isLocal: boolean,
): LandingWorkspaceLayoutState {
  if (isLocal && nextTab === "rich") {
    return {
      topCollapsed: true,
      richCollapsed: false,
    };
  }
  return {
    topCollapsed: current.topCollapsed,
    richCollapsed: false,
  };
}
