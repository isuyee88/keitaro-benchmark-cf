// B05 migration: delegate runtime-versions / runtime-delivery-versions canonical+digest to the codec.
import { readFileSync, writeFileSync, existsSync } from "node:fs";

const targets = [
  { file: "src/lib/runtime-versions.ts", importAnchor: `import { z } from "zod";` },
  { file: "src/lib/runtime-delivery-versions.ts", importAnchor: `const encoder = new TextEncoder();` },
];

for (const t of targets) {
  if (!existsSync(t.file)) continue;
  let src = readFileSync(t.file, "utf8");

  src = src.replace(/async function digest\(value: string\): Promise<string> \{[\s\S]*?\n\}/, "");
  src = src.replace(/function canonical\(value: unknown\): string \{[\s\S]*?\n\}/, "");

  src = src.replace(/digest\(/g, "runtimeVersionDigest(");
  src = src.replace(/canonical\(/g, "canonicalJson(");

  if (!src.includes("runtime-version-codec")) {
    src = src.replace(
      t.importAnchor,
      t.importAnchor + `\nimport { canonicalJson, runtimeVersionDigest } from "./runtime-version-codec";`,
    );
  }
  writeFileSync(t.file, src, "utf8");
  console.log("rewrote", t.file);
}
