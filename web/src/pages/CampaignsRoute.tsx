// CampaignsRoute.tsx —— Campaigns 列表迁移路由：默认 Mantine，?ui=legacy 回退旧 ObjectList。
import { lazy, Suspense, useState } from "react";
import { useSearchParams } from "react-router";

const CampaignsMantine = lazy(() => import("./CampaignsMantine"));
const LegacyCampaigns = lazy(() => import("../components/ObjectList"));

function legacyRequested(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem("campaigns.ui") === "legacy";
  } catch {
    return false;
  }
}

export default function CampaignsRoute() {
  const [params] = useSearchParams();
  // ObjectList rewrites its query params and may drop ?ui=; latch the fallback decision.
  const [legacy] = useState(() => {
    const requested = params.get("ui");
    if (requested === "mantine") return false;
    if (requested === "legacy") return true;
    return legacyRequested();
  });
  return (
    <Suspense fallback={<div className="p-6 text-sm text-slate-500">加载中…</div>}>
      {legacy ? <LegacyCampaigns name="campaigns" /> : <CampaignsMantine />}
    </Suspense>
  );
}
