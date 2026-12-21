// proposal-flow.ts —— #1547：优化提案审批流。
// 后端契约（src/routes/proposals.ts）：POST /:id/review 只改状态；POST /:id/apply 才真正执行。
// Approve 必须随后调用 apply，并把“已批准但未执行”的失败如实反馈给管理员。

export type ProposalDecision = "approved" | "rejected";
export type ProposalExecutionMode = "legacy" | "aip_readonly";

export interface ProposalDecisionApi {
  review(id: string, decision: ProposalDecision): Promise<unknown>;
  apply(id: string): Promise<unknown>;
}

export interface ProposalDecisionResult {
  reviewed: boolean;
  applied: boolean;
  notice: string | null;
  error: string | null;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function decideProposal(
  api: ProposalDecisionApi,
  id: string,
  decision: ProposalDecision,
  opts?: { executionMode?: ProposalExecutionMode },
): Promise<ProposalDecisionResult> {
  try {
    await api.review(id, decision);
  } catch (error) {
    return {
      reviewed: false,
      applied: false,
      notice: null,
      error: `Could not review proposal ${id}: ${errorMessage(error)}`,
    };
  }
  if (decision === "rejected") {
    return { reviewed: true, applied: false, notice: `Proposal ${id} rejected.`, error: null };
  }
  if (opts?.executionMode === "aip_readonly") {
    return {
      reviewed: true,
      applied: false,
      notice: `AIP proposal ${id} reviewed (read-only; legacy apply disabled).`,
      error: null,
    };
  }
  try {
    await api.apply(id);
    return { reviewed: true, applied: true, notice: `Proposal ${id} approved and executed.`, error: null };
  } catch (error) {
    return {
      reviewed: true,
      applied: false,
      notice: `Proposal ${id} approved.`,
      error: `Proposal ${id} was approved but could not be executed: ${errorMessage(error)}`,
    };
  }
}
