import type { IndependentTargetBinding } from "./independent-runtime";
import {
  dispatchVisitorBinding,
  resolveBindingPolicy,
  type VisitorBindingPolicyContext,
  type VisitorBundleStub,
} from "./visitor-binding";

export type IndependentVisitorBindingContext = VisitorBindingPolicyContext;

/** The caller owns cookie issuance and Campaign-scoped DO routing; runtime owns eligible snapshot IDs. */
export function independentVisitorBinding(
  stub: VisitorBundleStub,
  context: IndependentVisitorBindingContext,
): IndependentTargetBinding | undefined {
  const policy = resolveBindingPolicy(context);
  if (!policy) return undefined;
  return (choice) => dispatchVisitorBinding(stub, context, policy, choice);
}
