// B07 migration: delegate escapeHtmlAttr/escapeText/scriptString/escapeScriptString to output-escaping.
import { readFileSync, writeFileSync, existsSync } from "node:fs";

const files = [
  {
    file: "src/lib/landing-alias.ts",
    // escapeHtmlAttr(5-char body)
    localFn: `function escapeHtmlAttr(value: string): string {\n  return value\n    .replaceAll("&", "&amp;")\n    .replaceAll('"', "&quot;")\n    .replaceAll("'", "&#39;")\n    .replaceAll("<", "&lt;")\n    .replaceAll(">", "&gt;");\n}`,
    wrapper: `function escapeHtmlAttr(value: string): string {\n  return escapeHtmlAttribute(value);\n}`,
  },
  {
    file: "src/lib/landing-preload.ts",
    localFn: `function escapeHtmlAttr(value: string): string {\n  return value\n    .replaceAll("&", "&amp;")\n    .replaceAll('"', "&quot;")\n    .replaceAll("'", "&#39;")\n    .replaceAll("<", "&lt;")\n    .replaceAll(">", "&gt;");\n}`,
    wrapper: `function escapeHtmlAttr(value: string): string {\n  return escapeHtmlAttribute(value);\n}`,
  },
  {
    file: "src/lib/redirection-middleware.ts",
    localFn: `function escapeHtmlAttr(value: string): string {\n  return value\n    .replaceAll("&", "&amp;")\n    .replaceAll('"', "&quot;")\n    .replaceAll("'", "&#39;")\n    .replaceAll("<", "&lt;")\n    .replaceAll(">", "&gt;");\n}`,
    wrapper: `function escapeHtmlAttr(value: string): string {\n  return escapeHtmlAttribute(value);\n}`,
  },
  {
    file: "src/lib/click-response.ts",
    localFn: `function escapeHtmlAttr(value: string): string {\n  return value\n    .replaceAll("&", "&amp;")\n    .replaceAll('"', "&quot;")\n    .replaceAll("'", "&#39;")\n    .replaceAll("<", "&lt;")\n    .replaceAll(">", "&gt;");\n}`,
    wrapper: `function escapeHtmlAttr(value: string): string {\n  return escapeHtmlAttribute(value);\n}`,
  },
];

const jsFn =
  "function scriptString(value: string): string {\n  return JSON.stringify(value)\n    .replaceAll(\"<\", \"\\\\u003c\")\n    .replaceAll(\">\", \"\\\\u003e\")\n    .replaceAll(\"&\", \"\\\\u0026\")\n    .replaceAll(\"\\u2028\", \"\\\\u2028\")\n    .replaceAll(\"\\u2029\", \"\\\\u2029\");\n}";
const jsWrapper =
  "function scriptString(value: string): string {\n  return escapeJavaScriptString(value);\n}";
const jsFn2 = jsFn.replace("function scriptString", "function escapeScriptString");
const jsWrapper2 = jsWrapper.replace("function scriptString", "function escapeScriptString");

for (const f of files) {
  if (!existsSync(f.file)) continue;
  let src = readFileSync(f.file, "utf8");
  const before = src;
  src = src.split(f.localFn).join(f.wrapper);
  src = src.split(jsFn).join(jsWrapper);
  src = src.split(jsFn2).join(jsWrapper2);
  if (src === before) {
    console.log("NO MATCH:", f.file);
    continue;
  }
  if (!src.includes('"./output-escaping";')) {
    src = src.replace(/^import /m, 'import { escapeHtmlAttribute, escapeJavaScriptString } from "./output-escaping";\nimport ');
  }
  writeFileSync(f.file, src, "utf8");
  console.log("rewrote", f.file);
}

// landing-cta.ts: escapeText === escapeHtmlAttribute (same 5-char set)
const cta = "src/lib/landing-cta.ts";
if (existsSync(cta)) {
  let src = readFileSync(cta, "utf8");
  const oldEscape =
    'const escapeText = (value: string) =>\n  value.replace(/[&<>"\']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", \'"\': "&quot;", "\'": "&#39;" })[char]!);';
  if (src.includes(oldEscape)) {
    src = src.replace(
      oldEscape,
      '// escapeText 与 escapeHtmlAttribute 为同一五字符集（B07），直接委托单一实现。\nconst escapeText = escapeHtmlAttribute;',
    );
    if (!src.includes('"./output-escaping";')) {
      src = src.replace(/^import /m, 'import { escapeHtmlAttribute } from "./output-escaping";\nimport ');
    }
    writeFileSync(cta, src, "utf8");
    console.log("rewrote", cta);
  } else {
    console.log("CTA escape text not matched; manual check needed");
  }
}