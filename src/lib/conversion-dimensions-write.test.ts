import { beforeEach, describe, expect, it } from "vitest";
import { createTestD1 } from "./testing/sqlite-d1";
import {
  prepareSyncConversionDimsByCampaignClick,
  syncConversionDimsByConversionClick,
  type ConversionDimensionPatch,
} from "./conversion-dimensions-write";
import { executeBatch } from "../infra/db";

const SAMPLE_DIMS: ConversionDimensionPatch = {
  country: "US",
  device: "mobile",
  os: "iOS",
  browser: "Safari",
  subId1: "s1",
  subId2: "s2",
  subId3: "s3",
  subId4: "s4",
  subId5: "s5",
  mobileOperator: "AT&T",
  site: "pub.example",
};

describe("conversion-dimensions-write SSOT (#1746 C1-4)", () => {
  let db: Awaited<ReturnType<typeof createTestD1>>;

  beforeEach(async () => {
    db = await createTestD1();
    await db
      .prepare(
        `INSERT INTO conversions (conversion_id, click_id, campaign_id, status, country, site)
         VALUES ('cv-1', 'clk-1', 'camp-1', 'approved', 'DE', ''),
                ('cv-2', 'clk-2', 'camp-1', 'approved', '', 'keep.example')`,
      )
      .run();
  });

  it("fills only null/empty columns and maps mobileOperator & site to their exact columns on DO batch path", async () => {
    await executeBatch(db, [prepareSyncConversionDimsByCampaignClick(db, SAMPLE_DIMS, "camp-1", "clk-1")]);
    const row = (await db
      .prepare(
        `SELECT country, device, os, browser, sub_id_1, sub_id_2, sub_id_3, sub_id_4, sub_id_5, mobile_operator, site
         FROM conversions WHERE conversion_id = 'cv-1'`,
      )
      .first()) as Record<string, string | null>;
    expect(row).toEqual({
      country: "DE", // preserved existing non-empty value
      device: "mobile",
      os: "iOS",
      browser: "Safari",
      sub_id_1: "s1",
      sub_id_2: "s2",
      sub_id_3: "s3",
      sub_id_4: "s4",
      sub_id_5: "s5",
      mobile_operator: "AT&T",
      site: "pub.example",
    });
  });

  it("fills only null/empty columns with identical mapping on AE backfill path", async () => {
    const updated = await syncConversionDimsByConversionClick(db, SAMPLE_DIMS, "cv-2", "clk-2");
    expect(updated).toBe(true);
    const row = (await db
      .prepare(
        `SELECT country, device, os, browser, sub_id_1, sub_id_2, sub_id_3, sub_id_4, sub_id_5, mobile_operator, site
         FROM conversions WHERE conversion_id = 'cv-2'`,
      )
      .first()) as Record<string, string | null>;
    expect(row).toEqual({
      country: "US",
      device: "mobile",
      os: "iOS",
      browser: "Safari",
      sub_id_1: "s1",
      sub_id_2: "s2",
      sub_id_3: "s3",
      sub_id_4: "s4",
      sub_id_5: "s5",
      mobile_operator: "AT&T",
      site: "keep.example", // preserved existing non-empty value
    });
  });
});
