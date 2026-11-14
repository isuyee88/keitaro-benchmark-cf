// Local-only browser harness. Never import this file from a production entrypoint.
import production, { ClickContextShard, UniqueShard as ProductionUniqueShard } from "../../index";
import type { Env } from "../../types";
import { enableProgressionCapture, registerVerifiedCaptureDeployment } from "../progression-capture";

export { ClickContextShard };

export class UniqueShard extends ProductionUniqueShard {
  async isUnique(...input: Parameters<ProductionUniqueShard["isUnique"]>) {
    const count = (await this.ctx.storage.get<number>("navigation-test:unique-calls")) ?? 0;
    await this.ctx.storage.put("navigation-test:unique-calls", count + 1);
    return super.isUnique(...input);
  }

  async inspectNavigation() {
    return { uniqueCalls: (await this.ctx.storage.get<number>("navigation-test:unique-calls")) ?? 0 };
  }
}

const clicks: AnalyticsEngineDataPoint[] = [];
const progression: AnalyticsEngineDataPoint[] = [];
const versionId = "00000000-0000-4000-8000-000000000001";
const deploymentId = "00000000-0000-4000-8000-000000000002";
const versionTag = `gh-${"0".repeat(40)}`;
const releaseMessage = "local synthetic Chromium navigation fixture; never a production receipt";

export default {
  async fetch(request: Request, env: Env, context: ExecutionContext) {
    const url = new URL(request.url);
    if (url.pathname === "/api/__navigation_test/capture") {
      const scope = (await request.json()) as { campaignId: string; flowId: string };
      const registered = await registerVerifiedCaptureDeployment(env, {
        expectedTag: versionTag,
        expectedMessage: releaseMessage,
        deployment: { id: deploymentId, versions: [{ version_id: versionId, percentage: 100 }] },
        version: {
          id: versionId,
          annotations: { "workers/tag": versionTag, "workers/message": releaseMessage },
        },
        health: {
          status: "ok",
          environment: "preview",
          cloudflareVersion: { id: versionId, tag: versionTag },
          db: "local synthetic D1",
        },
      });
      return Response.json({ registered, enabled: await enableProgressionCapture(env, scope) });
    }
    if (url.pathname === "/api/__navigation_test/observations") {
      const campaignId = url.searchParams.get("campaignId")!;
      const stub = env.UNIQUE_DO.get(env.UNIQUE_DO.idFromName(campaignId)) as unknown as {
        inspectNavigation(): Promise<{ uniqueCalls: number }>;
      };
      return Response.json({
        clicks: clicks.filter((point) => point.indexes?.[0] === campaignId),
        progression: progression.filter((point) => point.indexes?.[0] === campaignId),
        ...(await stub.inspectNavigation()),
      });
    }
    // Forward real writes to local Miniflare AE bindings while recording their exact arguments.
    const observe = (binding: AnalyticsEngineDataset, values: AnalyticsEngineDataPoint[]) => ({
      writeDataPoint(point: AnalyticsEngineDataPoint) {
        values.push(structuredClone(point));
        binding.writeDataPoint(point);
      },
    });
    return production.fetch(
      request,
      {
        ...env,
        CLICK_AE: observe(env.CLICK_AE, clicks),
        PROGRESSION_AE: observe(env.PROGRESSION_AE, progression),
      },
      context,
    );
  },
};
