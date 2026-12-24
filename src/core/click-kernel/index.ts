export {
  CLICK_KERNEL_BUNDLE_VERSION,
  clickKernelBundleSchema,
  clickKernelFlowRowSchema,
  clickKernelFlowSchema,
  clickKernelOfferSchema,
  compileClickKernelBundle,
  type ClickKernelBundle,
  type ClickKernelFlow,
  type ClickKernelFlowRow,
  type ClickKernelOffer,
  type CompileClickKernelInput,
} from "./snapshot";

export {
  CLICK_KERNEL_FLAG_KEY,
  CLICK_KERNEL_FLAG_KEY_ENV,
  FLAG_ABSENT_SENTINEL,
  DEFAULT_CLICK_KERNEL_FLAGS,
  clickKernelRuntimeFlagsSchema,
  resolveClickKernelFlags,
  resolveFlagKey,
  type ClickKernelRuntimeFlags,
  type FlagshipBindingLike,
  type FlagshipEvaluationContext,
  type FlagshipProviderPort,
  type ResolvedClickKernelFlags,
} from "./flags";

export {
  selectFirstDefaultFlow,
  selectFirstForcedFlow,
  selectFlowByPriority,
  selectRegularFlowByRotation,
  type FlowPriorityCandidate,
  type FlowRotationMode,
} from "./flow-priority";

export {
  compareShadowDecision,
  evaluateClickKernel,
  type ClickKernelDecision,
  type ClickKernelEvalInput,
  type ShadowComparableDecision,
  type ShadowDecisionDiff,
} from "./evaluator";
