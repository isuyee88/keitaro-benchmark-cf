#!/usr/bin/env node
/**
 * i18n Extract: Extract all Chinese strings from a file with line numbers
 *
 * Usage:
 *   node ops/scripts/dev/i18n-extract.mjs <file_path>
 *
 * Output: JSON array of { line, text, context }
 */
import { readFileSync } from "fs";

const filePath = process.argv[2];
if (!filePath) {
  console.error("Usage: node i18n-extract.mjs <file_path>");
  process.exit(1);
}

// Regex to match Chinese characters in strings
const CHINESE_REGEX = /(['"`])([^'"`]*[一-龥]+[^'"`]*)\1/g;

function extractChineseStrings(content, filePath) {
  const lines = content.split("\n");
  const results = [];

  lines.forEach((line, idx) => {
    const lineNum = idx + 1;
    let match;

    // Skip comments (basic heuristic)
    const trimmed = line.trim();
    if (trimmed.startsWith("//") || trimmed.startsWith("*") || trimmed.startsWith("/*")) {
      return; // Allow Chinese in comments
    }

    while ((match = CHINESE_REGEX.exec(line)) !== null) {
      const text = match[2];
      const context = line.trim();

      results.push({
        line: lineNum,
        text,
        context,
        quote: match[1],
      });
    }
  });

  return results;
}

try {
  const content = readFileSync(filePath, "utf8");
  const strings = extractChineseStrings(content, filePath);

  console.log(
    JSON.stringify(
      {
        file: filePath,
        count: strings.length,
        strings,
      },
      null,
      2,
    ),
  );

  process.exit(strings.length > 0 ? 1 : 0);
} catch (err) {
  console.error(`Error: ${err.message}`);
  process.exit(1);
}
