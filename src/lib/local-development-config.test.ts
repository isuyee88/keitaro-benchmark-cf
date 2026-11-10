import { afterEach, describe, expect, it, vi } from "vitest";
import { cloudflare } from "@cloudflare/vite-plugin";
import config from "../../vite.config";

vi.mock("@cloudflare/vite-plugin", () => ({ cloudflare: vi.fn(() => ({ name: "cloudflare" })) }));
vi.mock("@vitejs/plugin-react", () => ({ default: () => ({ name: "react" }) }));
vi.mock("@tailwindcss/vite", () => ({ default: () => ({ name: "tailwind" }) }));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

function bindingOptions(command: "serve" | "build", mode: string, isPreview = false) {
  if (typeof config !== "function") throw new Error("expected Vite config factory");
  config({ command, mode, isPreview });
  return vi.mocked(cloudflare).mock.calls.at(-1)?.[0];
}

describe("local remote bindings stay within development sessions", () => {
  it("connects an explicit remote development session to simulated production resources", () => {
    expect(bindingOptions("serve", "remote")).toMatchObject({
      configPath: "wrangler.dev-remote.jsonc",
      remoteBindings: true,
    });
  });

  it.each(["production", "remote"])("builds with release bindings even in mode %s", (mode) => {
    vi.stubEnv("CF_REMOTE_BINDINGS", "1");
    expect(bindingOptions("build", mode)).toMatchObject({
      configPath: "wrangler.jsonc",
      remoteBindings: false,
    });
  });

  it("keeps built preview sessions offline when the development opt-in is inherited", () => {
    vi.stubEnv("CF_REMOTE_BINDINGS", "1");
    expect(bindingOptions("serve", "remote", true)).toMatchObject({
      configPath: "wrangler.jsonc",
      remoteBindings: false,
    });
  });
});
