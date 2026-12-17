import { vi } from "vitest";
import { createTestD1 } from "./sqlite-d1";
import { saveFlowRuntimeVersion, saveLandingRuntimeVersion } from "../runtime-versions";
import type { Env, Ct3TokenPayload } from "../../types";
// @ts-ignore Worker typecheck excludes Node types; vitest runs this in Node.
const { readFileSync } = await import("node:fs");

export const runtimeSecret = "independent-runtime-test-secret-00000000";
export const runtimeOrigin = "https://tracker.example";
export const runtimeRevision = "b160848d-0474-4adf-993c-5bd72ee7dafd";
export const runtimeClick = "64d60984-0177-4449-a03e-a27d653d15be";
export const runtimeNow = Date.now();
export const runtimeDimensions = { country: "US", device: "desktop" as const, os: "windows", browser: "chrome" };
export const runtimeHtml = '<h1>{offer}</h1><a href="{offer}">Continue</a>';
export async function independentFixture(stage: "before_click" | "after_click" = "before_click", noLanding = false) {
  const DB = await createTestD1();
  if (!DB.raw.prepare("SELECT name FROM sqlite_master WHERE name='runtime_flow_versions'").get())
    DB.exec(readFileSync("migrations/0042_runtime_versions.sql", "utf8"));
  await DB.prepare("INSERT INTO campaigns(id,name,state) VALUES(1,'Campaign','active')").run();
  await DB.prepare(
    "INSERT INTO flows(id,campaign_id,name,state,landing_offer_mode,schema_revision) VALUES(2,'1','Flow','active','independent',?)",
  )
    .bind(runtimeRevision)
    .run();
  await DB.prepare("INSERT INTO landings(id,name,html) VALUES(3,'Landing',?)").bind(runtimeHtml).run();
  await DB.prepare("INSERT INTO offers(id,name,url) VALUES(4,'Offer','https://offer.example/path?keep=1')").run();
  await DB.prepare("INSERT INTO offers(id,name,url) VALUES(5,'Alternative','https://alternative.example/path')").run();
  const landing = (await saveLandingRuntimeVersion(DB, { landingId: "3", html: runtimeHtml }))!;
  const version = await saveFlowRuntimeVersion(DB, {
    v: 1,
    campaignId: "1",
    flowId: "2",
    schemaRevision: runtimeRevision,
    offerSelection: stage,
    landingPool: noLanding ? [] : [{ landingId: "3", landingVersionId: landing.contentHash, weight: 100, position: 0 }],
    offerPool: [{ offerId: "4", weight: 100, position: 0 }],
  });
  const writeClick = vi.fn();
  const writeProgression = vi.fn();
  const unique = vi.fn();
  const env = {
    DB,
    CLICK_TOKEN_SECRET: runtimeSecret,
    CLICK_TOKEN_SECRET_PREVIOUS: "",
    CLICK_AE: { writeDataPoint: writeClick },
    PROGRESSION_AE: { writeDataPoint: writeProgression },
    UNIQUE_DO: { get: unique },
    ENVIRONMENT: "prod",
  } as unknown as Env;
  const root: Ct3TokenPayload = {
    clickId: runtimeClick,
    campaignId: "1",
    flowId: "2",
    landingId: "",
    offerId: "",
    sourceId: "",
    variant: "",
    issuedAt: new Date(runtimeNow).toISOString(),
  };
  return { DB, env, version, landing, root, writeClick, writeProgression, unique };
}

export function independentInput(fixture: Awaited<ReturnType<typeof independentFixture>>) {
  return {
    version: fixture.version,
    root: fixture.root,
    audience: runtimeOrigin,
    macros: { source: "root-source", cost: "1.25", keyword: "root-keyword" },
    privacy: true,
    collectClicks: true,
    dimensions: runtimeDimensions,
    captureGeneration: "business:runtime-v1",
    nowMs: runtimeNow,
  };
}
