import type { IndependentTargetBinding } from "./independent-runtime";
import { bindingTtlSeconds, type VisitorBundleStub } from "./visitor-binding";

export interface IndependentVisitorBindingContext {
  /** Authenticated browser identity from visitorIdentity, shared by entry and CTA handlers. */
  visitorKey: string;
  /** Current Campaign policy epoch; handlers obtain policy/epoch from trusted configuration. */
  generation: string;
  flowId: string;
  policy: string | null | undefined;
  ttlSeconds?: number | null;
  privacy: boolean;
  trackingCookies: boolean;
}

/** The caller owns cookie issuance and Campaign-scoped DO routing; runtime owns eligible snapshot IDs. */
export function independentVisitorBinding(
  stub: VisitorBundleStub,
  context: IndependentVisitorBindingContext,
): IndependentTargetBinding | undefined {
  if (!context.privacy || !context.trackingCookies || (context.policy !== "sl" && context.policy !== "slo"))
    return undefined;
  const policy = context.policy;
  return (choice) =>
    stub.selectVisitorBundle({
      visitorKey: context.visitorKey,
      generation: context.generation,
      flowId: context.flowId,
      policy,
      ttlSeconds: bindingTtlSeconds(context.ttlSeconds),
      flowVersionId: choice.flowVersionId,
      stage: choice.stage,
      selectionStage: choice.selectionStage,
      eligibleLandingIds: choice.eligibleLandingIds,
      eligibleOfferIds: choice.eligibleOfferIds,
      proposedLandingId: choice.proposedLandingId,
      proposedOfferId: choice.proposedOfferId,
      ...(choice.pairedRows === undefined ? {} : { pairedRows: choice.pairedRows }),
      ...(choice.rowSeed === undefined ? {} : { rowSeed: choice.rowSeed }),
    });
}
