/**
 * @module web/src/pages/entity-editor/types
 * Shared TypeScript types and interfaces for the EntityEditor page and its submodules.
 */
import type { EntityName } from "../../lib/entities";

/**
 * Props accepted by the top-level `EntityEditor` page/overlay component.
 */
export interface EntityEditorProps {
  /** Target entity collection name (e.g. `campaigns`, `offers`, `flows`). */
  name: EntityName;
  /** Explicit record ID when rendered as an embedded overlay (e.g. `?flow=<id>`). */
  recordId?: string;
  /** Fallback navigation path when closing the editor. */
  returnTo?: string;
  /** When true, skips registering a top-level leave blocker (used by embedded Flow overlays). */
  embedded?: boolean;
}

/**
 * Single paired rotation row inside a Flow's Schema editor.
 */
export interface FlowRowEntry {
  /** Selected Landing ID, or empty string for flow-level fallback. */
  landing_id: string;
  /** Selected Offer ID, or empty string for flow-level fallback. */
  offer_id: string;
  /** Relative rotation weight (>= 0). */
  weight: number;
  /** Zero-based display/evaluation order. */
  position: number;
}

/**
 * Form state for the inline "Create Flow" modal inside CampaignEditorSection.
 */
export interface FlowForm {
  name: string;
  state: string;
  landing_offer_mode: string;
  is_default: number;
  offer_id: string;
  landing_id: string;
  position: number;
  collect_clicks: number;
  schema_type: string;
  offer_selection: string;
  direct_url: string;
  action_type: string;
  action_payload: string;
  filters: string;
  monitoring: number;
  notes: string;
}

/**
 * Time window selector for Campaign Flows operational statistics.
 */
export type FlowStatsRange = "24h" | "7d" | "30d";

/**
 * State for the shared confirmation dialog inside EntityEditor.
 */
export interface EditorConfirmState {
  title: string;
  message: string;
  confirmLabel?: string;
  tone?: "default" | "danger";
  onConfirm: () => void;
}

/**
 * Single additional domain hostname row during batch domain creation.
 */
export interface DomainHostRow {
  id: string;
  value: string;
}

/**
 * Summary of a batch domain creation run.
 */
export interface DomainBatchResult {
  created: string[];
  failed: Array<{ hostname: string; reason: string }>;
}
