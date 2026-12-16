#!/usr/bin/env node
/**
 * Audit hardcoded Chinese text in source files
 * Scans .ts/.tsx files (excluding locales/) for Chinese characters
 */
import { readFileSync, readdirSync, statSync } from "fs";
import { join, relative } from "path";

const EXCLUDE_DIRS = ["node_modules", "dist", ".git", "locales", "tmp"];
const INCLUDE_EXTS = [".ts", ".tsx", ".js", ".jsx"];
const CHINESE_REGEX = /[一-龥]/;

function* walkFiles(dir, base = dir) {
  const entries = readdirSync(dir);
  for (const entry of entries) {
    const fullPath = join(dir, entry);
    const stat = statSync(fullPath);
    if (stat.isDirectory()) {
      if (!EXCLUDE_DIRS.includes(entry)) {
        yield* walkFiles(fullPath, base);
      }
    } else if (INCLUDE_EXTS.some((ext) => entry.endsWith(ext))) {
      yield relative(base, fullPath).replace(/\\/g, "/");
    }
  }
}

function scanFile(path) {
  const content = readFileSync(path, "utf8");
  const lines = content.split("\n");
  const matches = [];

  lines.forEach((line, idx) => {
    if (CHINESE_REGEX.test(line)) {
      // Skip comments
      const trimmed = line.trim();
      if (trimmed.startsWith("//") || trimmed.startsWith("*")) return;

      matches.push({
        line: idx + 1,
        text: line.trim().slice(0, 80),
      });
    }
  });

  return matches;
}

function main() {
  console.log("[i18n-audit] Scanning for hardcoded Chinese text...\n");

  const results = [];
  const rootDirs = ["web/src", "src"];

  for (const rootDir of rootDirs) {
    const fullRoot = join(process.cwd(), rootDir);
    for (const relFile of walkFiles(fullRoot, fullRoot)) {
      const fullPath = join(fullRoot, relFile);
      const matches = scanFile(fullPath);
      if (matches.length > 0) {
        results.push({ file: join(rootDir, relFile).replace(/\\/g, "/"), matches });
      }
    }
  }

  if (results.length === 0) {
    console.log("✅ No hardcoded Chinese text found");
    return;
  }

  console.log(`⚠️  Found hardcoded Chinese in ${results.length} files:\n`);

  let totalLines = 0;
  results.forEach(({ file, matches }) => {
    console.log(`${file} (${matches.length} lines)`);
    matches.slice(0, 3).forEach((m) => {
      console.log(`  L${m.line}: ${m.text}`);
    });
    if (matches.length > 3) {
      console.log(`  ... and ${matches.length - 3} more lines`);
    }
    console.log();
    totalLines += matches.length;
  });

  console.log(`Total: ${results.length} files, ${totalLines} lines with Chinese text`);
  process.exit(1);
}

main();
