#!/usr/bin/env node
// extract-i18n.mjs — 扫描 .tsx/.ts 文件中的中文字符串，生成 zh-CN.json 翻译文件。
// 用法：node ops/scripts/dev/extract-i18n.mjs > web/src/locales/zh-CN.json

import { readFileSync, readdirSync, statSync } from "fs";
import { join } from "path";

const CHINESE_REGEX = /[一-龥]+/;
const STRING_LITERAL_REGEX = /["'`]([^"'`]*[一-龥][^"'`]*)["'`]/g;

const translations = new Map();
let keyCounter = 0;

function generateKey(text) {
  // 尝试从文本生成语义化 key（前 3 个中文词 + 计数器）
  const words = text.match(/[一-龥]{1,4}/g);
  if (!words) return `text_${keyCounter++}`;
  const prefix = words.slice(0, 3).join("_");
  return `${prefix}_${keyCounter++}`;
}

function extractFromFile(filePath) {
  try {
    const content = readFileSync(filePath, "utf-8");
    let match;
    while ((match = STRING_LITERAL_REGEX.exec(content)) !== null) {
      const text = match[1].trim();
      if (text && CHINESE_REGEX.test(text) && !text.includes("\\u") && text.length < 200) {
        // 跳过注释（简单启发式：以 // 或 /* 开头）
        if (!text.startsWith("//") && !text.startsWith("/*")) {
          if (!translations.has(text)) {
            translations.set(text, generateKey(text));
          }
        }
      }
    }
  } catch (err) {
    console.error(`Error reading ${filePath}:`, err.message);
  }
}

function walkDir(dir, callback) {
  try {
    const files = readdirSync(dir);
    for (const file of files) {
      const filePath = join(dir, file);
      const stat = statSync(filePath);
      if (stat.isDirectory()) {
        if (file !== "node_modules" && file !== "dist" && file !== ".git") {
          walkDir(filePath, callback);
        }
      } else if (file.endsWith(".tsx") || file.endsWith(".ts")) {
        callback(filePath);
      }
    }
  } catch (err) {
    console.error(`Error walking ${dir}:`, err.message);
  }
}

// 扫描 web/src
walkDir("web/src", extractFromFile);

// 输出 JSON（key → text）
const output = {};
const sorted = Array.from(translations.entries()).sort((a, b) => a[0].localeCompare(b[0]));
for (const [text, key] of sorted) {
  output[key] = text;
}

console.log(JSON.stringify(output, null, 2));
console.error(`\n✓ 提取 ${translations.size} 条翻译文本`);
