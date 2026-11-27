// flow-membership.ts —— Campaign → Flow 归属计数。
//
// 归属唯一权威是 `campaign_flows` 关联；`flows.campaign_id` 只是派生镜像，命名其中一个关联
// （见 src/lib/flow-visibility.ts）。服务端列表按关联派生出 `campaign_ids` 后下发，客户端只能用
// 它展开，禁止再读镜像列——否则被两个 Campaign 共享的 Flow 只在镜像命中的那个 Campaign 下计数。

export function flowCountByCampaign(flows: ReadonlyArray<Record<string, unknown>>): Map<string, number> {
  const map = new Map<string, number>();
  for (const flow of flows) {
    const campaignIds = Array.isArray(flow.campaign_ids) ? flow.campaign_ids : [];
    for (const raw of campaignIds) {
      const campaignId = String(raw ?? "");
      if (!campaignId) continue;
      map.set(campaignId, (map.get(campaignId) ?? 0) + 1);
    }
  }
  return map;
}

/** Campaign ids a single Flow is attached to, from the same server-derived field. */
export function flowCampaignIds(flow: Record<string, unknown> | undefined | null): string[] {
  if (!flow) return [];
  return (Array.isArray(flow.campaign_ids) ? flow.campaign_ids : []).map((raw) => String(raw ?? "")).filter(Boolean);
}
