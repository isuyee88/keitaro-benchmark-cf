import { test } from "node:test";
import assert from "node:assert/strict";
import { BUCKET_INSERT_SQL, collectBucketRows, collectBucketSqls, escapeSqlLiteral } from "./ipdb-to-d1.mjs";

test("escapeSqlLiteral 转义单引号", () => {
  assert.equal(escapeSqlLiteral("a'b"), "'a''b'");
  assert.equal(escapeSqlLiteral("plain"), "'plain'");
});

test("collectBucketSqls 遍历 v4/v6 桶并跳过 ASN/meta 键", async () => {
  const generation = "g-1";
  const keysByFamily = {
    "ipdb:idx:g-1:v4:": ["ipdb:idx:g-1:v4:3", "ipdb:idx:g-1:v4:45", "ipdb:idx:g-1:v4:bad:x"],
    "ipdb:idx:g-1:v6:": ["ipdb:idx:g-1:v6:26001f00"],
  };
  const values = {
    "ipdb:idx:g-1:v4:3": "[]",
    "ipdb:idx:g-1:v4:45": "[45]",
    "ipdb:idx:g-1:v4:bad:x": "[bad]",
    "ipdb:idx:g-1:v6:26001f00": "[6]",
  };
  const { sqls, buckets } = await collectBucketSqls({
    generation,
    listKeys: (prefix) => keysByFamily[prefix] ?? [],
    kvGet: (key) => values[key] ?? null,
  });
  assert.equal(buckets, 3); // v4:3, v4:45, v6:26001f00（跳过含冒号桶 bad:x）
  assert.equal(sqls.length, 3);
  for (const sql of sqls) {
    assert.match(sql, /INSERT INTO ip_index_buckets/);
    assert.match(sql, /ON CONFLICT\(generation, family, bucket\) DO NOTHING/);
  }
  // ASN/meta 前缀不触发 list/get
  assert.ok(sqls.every((s) => !s.includes("asn") && !s.includes(":meta")));
});

test("collectBucketSqls 幂等：同一代际两次运行生成相同 SQL", async () => {
  const input = {
    generation: "g-1",
    listKeys: async (prefix) => (prefix.endsWith("v4:") ? ["ipdb:idx:g-1:v4:3"] : []),
    kvGet: async () => "[]",
  };
  const first = await collectBucketSqls(input);
  const second = await collectBucketSqls(input);
  assert.deepEqual(first.sqls, second.sqls);
  assert.equal(first.buckets, 1);
  assert.equal(second.buckets, 1);
});

test("collectBucketSqls 对 KV 缺失的桶跳过（值为 null）", async () => {
  const { buckets, sqls } = await collectBucketSqls({
    generation: "g-1",
    listKeys: async () => ["ipdb:idx:g-1:v4:9"],
    kvGet: async () => null,
  });
  assert.equal(buckets, 0);
  assert.equal(sqls.length, 0);
});

test("collectBucketRows 产出参数化回填行（大 payload 不拼进 SQL 文本）", async () => {
  const big = JSON.stringify(Array.from({ length: 2000 }, (_, i) => [[i, i + 1, 0]]));
  const { rows, buckets } = await collectBucketRows({
    generation: "g-1",
    listKeys: async (prefix) => (prefix.endsWith("v4:") ? ["ipdb:idx:g-1:v4:52"] : []),
    kvGet: async () => big,
  });
  assert.equal(buckets, 1);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].payload, big);
  assert.equal(rows[0].family, "v4");
  assert.equal(rows[0].bucket, "52");
  assert.match(BUCKET_INSERT_SQL, /VALUES \(\?, \?, \?, \?\)/);
  assert.match(BUCKET_INSERT_SQL, /ON CONFLICT\(generation, family, bucket\) DO NOTHING/);
  assert.ok(BUCKET_INSERT_SQL.length < 300);
});
