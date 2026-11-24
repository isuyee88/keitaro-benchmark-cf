// MantineEntityRoute.tsx —— 通用实体列表路由：默认 Mantine，?ui=legacy / localStorage <name>.ui=legacy 回退 ObjectList。
import { lazy, Suspense, useState } from "react";
import { useSearchParams } from "react-router";

import type { EntityName } from "../lib/entities";

const MantineEntityList = lazy(() => import("../components/MantineEntityList"));
const LegacyEntityList = lazy(() => import("../components/ObjectList"));

function legacyRequested(name: EntityName): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(`${name}.ui`) === "legacy";
  } catch {
    return false;
  }
}

export default function MantineEntityRoute({ name }: { name: EntityName }) {
  const [params] = useSearchParams();
  // ObjectList rewrites its query params and may drop ?ui=; latch the fallback decision.
  const [legacy] = useState(() => {
    const requested = params.get("ui");
    if (requested === "mantine") return false;
    if (requested === "legacy") return true;
    return legacyRequested(name);
  });
  return (
    <Suspense fallback={<div className="p-6 text-sm text-slate-500">加载中…</div>}>
      {legacy ? <LegacyEntityList name={name} /> : <MantineEntityList name={name} />}
    </Suspense>
  );
}
