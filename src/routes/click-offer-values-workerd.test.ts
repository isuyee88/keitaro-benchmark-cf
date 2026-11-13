import { afterAll, beforeAll, describe, expect, it } from "vitest";

const miniflarePackage: string = "miniflare";
const esbuildPackage: string = "esbuild";
const { Miniflare } = await import(miniflarePackage);
const { build } = await import(esbuildPackage);

describe("paired Landing Offer macros through the production click route in workerd", () => {
  let runtime: {
    ready: Promise<URL>;
    dispose(): Promise<void>;
    getD1Database(binding: string): Promise<D1Database>;
    dispatchFetch(url: string, init: RequestInit): Promise<Response>;
  };
  let DB: D1Database;
  beforeAll(async () => {
    const output = await build({
      stdin: {
        contents: `
          import { Hono } from "hono";
          import { click } from "./src/routes/click.ts";
          import { createCt3 } from "./src/lib/ct3.ts";
          const secret="paired-offer-values-workerd-local-secret";
          const app=new Hono().route("/c",click);
          export default { async fetch(request,bindings) {
            const input=await request.json();const events=[];
            const offerId=input.offerId||"1";
            const values={
              ["offer:"+offerId]:JSON.stringify({offerId,url:"https://offer.example/",status:"active",offerName:"Published",offerValues:{brand:"Snapshot"}}),
              "flows:1":JSON.stringify([{flowId:"10",campaignId:"1",offerId,landingId:"20",isDefault:0,state:"active"}]),
              "landing:20":'<h1>{offer_name}</h1><p>{offer_value:brand}</p><a href="{offer}">CTA</a>',
            };
            const env={
              ENVIRONMENT:"test",CLICK_TOKEN_SECRET:secret,CLICK_TOKEN_SECRET_PREVIOUS:"",
              DOMAIN_CONFIG_CACHE:{get:async(key)=>values[key]??null},
              DB:input.useDb?bindings.DB:null,
              UNIQUE_DO:{idFromName:(name)=>name,get:()=>({isUnique:async()=>({isUnique:true,dupe:"ip_ua"})})},
              CLICK_AE:{writeDataPoint:(point)=>events.push(point)},
            };
            const token=await createCt3().sign({clickId:"fixture",campaignId:"1",offerId,flowId:"10",landingId:"20",variant:"",issuedAt:new Date().toISOString()},secret);
            const response=await app.fetch(new Request("https://paired.local/c/"+token,{headers:{"user-agent":"Mozilla/5.0"}}),env);
            return Response.json({status:response.status,headers:Object.fromEntries(response.headers),html:await response.text(),events});
          }};`,
        resolveDir: ".",
        loader: "ts",
      },
      bundle: true,
      format: "esm",
      platform: "browser",
      target: "es2022",
      external: ["cloudflare:workers"],
      write: false,
      logLevel: "silent",
    });
    runtime = new Miniflare({
      workers: [
        {
          config: {
            name: "paired-offer-values-test",
            compatibilityDate: "2026-11-10",
            manifest: {
              mainModule: "index.js",
              modules: { "index.js": { type: "esm", contents: output.outputFiles[0].text } },
            },
            env: { DB: { type: "d1", id: "paired-offer-values-local" } },
          },
        },
      ],
    });
    await runtime.ready;
    DB = await runtime.getD1Database("DB");
    await DB.exec(
      "CREATE TABLE networks(id INTEGER PRIMARY KEY,status TEXT,archived_at TEXT,offer_parameters TEXT); CREATE TABLE offers(id INTEGER PRIMARY KEY,name TEXT,values_json TEXT,url TEXT,status TEXT DEFAULT 'active',archived_at TEXT,network_id TEXT,conversion_cap_enabled INTEGER DEFAULT 0,daily_cap INTEGER,total_cap INTEGER,conversion_timezone TEXT,alternative_offer_id TEXT,redirect_type TEXT DEFAULT '302'); CREATE TABLE conversions(id TEXT PRIMARY KEY,offer_id TEXT,created_at TEXT,capacity_counted INTEGER)",
    );
    await DB.batch([
      DB.prepare(
        "INSERT INTO offers(id,name,values_json,url,conversion_cap_enabled,total_cap,alternative_offer_id) VALUES(1,'Original',?,'https://original.example',1,0,'2')",
      ).bind(JSON.stringify([{ name: "brand", value: "Wrong" }])),
      DB.prepare("INSERT INTO offers(id,name,values_json,url) VALUES(2,'Actual',?,'https://actual.example')").bind(
        JSON.stringify([{ name: "brand", value: "Current" }]),
      ),
      DB.prepare("INSERT INTO offers(id,name,values_json,url) VALUES(3,'Other',?,'https://other.example')").bind(
        JSON.stringify([{ name: "brand", value: "Separate" }]),
      ),
    ]);
  }, 30_000);
  afterAll(async () => {
    await runtime?.dispose();
  });
  async function request(input: { useDb: boolean; offerId?: string }) {
    const response = await runtime.dispatchFetch("https://paired.local/", {
      method: "POST",
      body: JSON.stringify(input),
    });
    expect(response.status).toBe(200);
    return response.json() as Promise<{
      status: number;
      headers: Record<string, string>;
      html: string;
      events: { blobs: string[] }[];
    }>;
  }
  function headersAndAttribution(result: Awaited<ReturnType<typeof request>>, offerId: string) {
    expect(result.status).toBe(200);
    expect(result.headers["set-cookie"]).toMatch(/ct=[^;]+; Max-Age=31536000/);
    expect(result.headers["server-timing"]).toMatch(/^worker;dur=/);
    expect(result.headers["cache-control"]).toContain("no-store");
    expect(result.headers["content-type"]).toContain("text/html");
    expect(result.events).toHaveLength(1);
    expect(result.events[0].blobs[0]).toMatch(/^[a-f0-9-]{36}$/);
    expect(result.events[0].blobs.slice(1, 4)).toEqual([offerId, "10", "20"]);
    expect(result.html).toContain('href="{offer}"');
  }
  it("renders published legacy KV metadata and preserves click cookies and timing headers", async () => {
    const result = await request({ useDb: false });
    headersAndAttribution(result, "1");
    expect(result.html).toContain("<h1>Published</h1><p>Snapshot</p>");
  });
  it("renders actual capacity fallback metadata without mixing another Offer, then refreshes renamed/cleared Values", async () => {
    const fallback = await request({ useDb: true });
    headersAndAttribution(fallback, "2");
    expect(fallback.html).toContain("<h1>Actual</h1><p>Current</p>");
    const other = await request({ useDb: true, offerId: "3" });
    headersAndAttribution(other, "3");
    expect(other.html).toContain("<h1>Other</h1><p>Separate</p>");
    await DB.prepare("UPDATE offers SET name='Renamed',values_json=NULL WHERE id=2").run();
    const updated = await request({ useDb: true });
    headersAndAttribution(updated, "2");
    expect(updated.html).toContain("<h1>Renamed</h1><p>{offer_value:brand}</p>");
  });
});
