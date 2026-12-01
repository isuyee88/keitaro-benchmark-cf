import { afterEach, describe, expect, it, vi } from "vitest";
import { cloudflare } from "@cloudflare/vite-plugin";
// Load the real configuration parser before timing individual binding contracts.
// The first remote case otherwise also pays Wrangler's one-time module startup.
import { unstable_readConfig } from "wrangler";
import { readFileSync } from "node:fs";
import { progressionDataset } from "./src/lib/progression-query";
import { clickAeDataset } from "./src/lib/ae-dataset";
import config from "./vite.config";
import { ASSET_BYPASS_PATTERNS } from "./src/lib/host-policy";

vi.mock("@cloudflare/vite-plugin", () => ({ cloudflare: vi.fn(() => ({ name: "cloudflare" })) }));
vi.mock("@vitejs/plugin-react", () => ({ default: () => ({ name: "react" }) }));
vi.mock("@tailwindcss/vite", () => ({ default: () => ({ name: "tailwind" }) }));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

async function bindingOptions(command: "serve" | "build", mode: string, isPreview = false) {
  if (typeof config !== "function") throw new Error("expected Vite config factory");
  await config({ command, mode, isPreview });
  return vi.mocked(cloudflare).mock.calls.at(-1)?.[0];
}

describe("local remote bindings stay within development sessions", () => {
  it("routes every continuation through the Worker before the production and development SPA fallback", async () => {
    const release = unstable_readConfig({ config: "wrangler.jsonc" });
    // #147 / #665 M1：除 isAssetPath 白名单（/assets/* 与 favicon/manifest）外所有路径先过 Worker
    // （Host 策略必须能看见真实入口）；SPA 深链由 Worker 通过 env.ASSETS 显式服务。
    expect(release.assets?.run_worker_first).toEqual(["/*", ...ASSET_BYPASS_PATTERNS]);
    expect(release.assets?.binding).toBe("ASSETS");
    await bindingOptions("serve", "remote");
    const remote = JSON.parse(readFileSync(new URL("./.wrangler.dev-remote.jsonc", import.meta.url), "utf8"));
    expect(remote.assets.run_worker_first).toEqual(release.assets?.run_worker_first);
  });

  it("uses the production role for both remote analytics datasets", async () => {
    await bindingOptions("serve", "remote");
    const remote = JSON.parse(readFileSync(new URL("./.wrangler.dev-remote.jsonc", import.meta.url), "utf8"));
    expect(progressionDataset(remote.vars.ENVIRONMENT)).toBe("production");
    expect(clickAeDataset(remote.vars.ENVIRONMENT)).toBe("keitaro_click_events");
    expect(remote.analytics_engine_datasets).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ binding: "CLICK_AE", dataset: "keitaro_click_events", remote: true }),
        expect.objectContaining({ binding: "PROGRESSION_AE", dataset: "keitaro_progression_events", remote: true }),
      ]),
    );
  });

  it("connects an explicit remote development session to generated simulated production resources", async () => {
    expect(await bindingOptions("serve", "remote")).toMatchObject({
      configPath: ".wrangler.dev-remote.jsonc",
      remoteBindings: true,
    });
  });

  it.each(["production", "remote"])("builds with release bindings even in mode %s", async (mode) => {
    vi.stubEnv("CF_REMOTE_BINDINGS", "1");
    expect(await bindingOptions("build", mode)).toMatchObject({
      configPath: "wrangler.jsonc",
      remoteBindings: false,
    });
  });

  it("keeps built preview sessions offline when the development opt-in is inherited", async () => {
    vi.stubEnv("CF_REMOTE_BINDINGS", "1");
    expect(await bindingOptions("serve", "remote", true)).toMatchObject({
      configPath: "wrangler.jsonc",
      remoteBindings: false,
    });
  });
});
