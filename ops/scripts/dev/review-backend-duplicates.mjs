#!/usr/bin/env node
// Syntax-only review aid for duplicate backend candidates.
// Same names and similar shapes are leads for manual business review, not proof of duplication.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import ts from "typescript";

const MIN_SHAPE_TOKENS = 30;
const MIN_SIMILARITY = 0.82;
const MAX_PAIRS = 40;

const files = execFileSync("git", ["ls-files", "src/**/*.ts", "shared/**/*.ts"], { encoding: "utf8" })
  .split(/\r?\n/)
  .filter((file) => file && !/\.(test|spec)\.ts$|\.d\.ts$/.test(file));

function functionName(node) {
  if (ts.isFunctionDeclaration(node) && node.name) return node.name.text;
  if (ts.isMethodDeclaration(node) && ts.isIdentifier(node.name)) return node.name.text;
  if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
    if (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer)) return node.name.text;
  }
  return null;
}

function functionBody(node) {
  if (ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) return node.body ?? null;
  if (ts.isVariableDeclaration(node)) return node.initializer?.body ?? null;
  return null;
}

function shapeTokens(body) {
  const tokens = [];
  const visit = (node) => {
    if (ts.isIdentifier(node)) {
      const parent = node.parent;
      const keepName =
        (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
        (ts.isPropertyAssignment(parent) && parent.name === node) ||
        (ts.isCallExpression(parent) && parent.expression === node);
      tokens.push(keepName ? `name:${node.text}` : "id");
    } else if (ts.isStringLiteralLike(node) || ts.isNumericLiteral(node)) {
      tokens.push("literal");
    } else if (!ts.isBlock(node) && !ts.isParameter(node) && !ts.isTypeNode(node)) {
      tokens.push(`kind:${ts.SyntaxKind[node.kind]}`);
    }
    ts.forEachChild(node, visit);
  };
  visit(body);
  return tokens;
}

function similarity(left, right) {
  const a = new Set(left);
  const b = new Set(right);
  let intersection = 0;
  for (const token of a) if (b.has(token)) intersection += 1;
  return intersection / Math.max(1, a.size + b.size - intersection);
}

const functions = [];
for (const file of files) {
  const source = readFileSync(file, "utf8");
  const sourceFile = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const visit = (node) => {
    const name = functionName(node);
    const body = name ? functionBody(node) : null;
    if (name && body) {
      const shape = shapeTokens(body);
      const { line } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
      functions.push({ file, line: line + 1, name, shape, exact: body.getText(sourceFile).replace(/\s+/g, "") });
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
}

const byName = new Map();
const byExact = new Map();
for (const item of functions) {
  byName.set(item.name, [...(byName.get(item.name) ?? []), item]);
  byExact.set(item.exact, [...(byExact.get(item.exact) ?? []), item]);
}

const sameNameGroups = [...byName.values()].filter((items) => new Set(items.map((item) => item.file)).size > 1);
const exactBodyGroups = [...byExact.values()].filter((items) => new Set(items.map((item) => item.file)).size > 1);
console.log(
  `files=${files.length} functions=${functions.length} sameNameGroups=${sameNameGroups.length} exactBodyGroups=${exactBodyGroups.length}`,
);
console.log("\n## Same function name in multiple files");
for (const [name, items] of [...byName].filter(([, value]) => new Set(value.map((item) => item.file)).size > 1)) {
  console.log(`\n${name}`);
  for (const item of items) console.log(`  ${item.file}:${item.line}`);
}

console.log("\n## Exact function bodies in multiple files");
for (const items of [...byExact.values()].filter((value) => new Set(value.map((item) => item.file)).size > 1)) {
  for (const item of items) console.log(`${item.file}:${item.line} ${item.name}`);
  console.log("");
}

console.log("\n## Similar function shapes (manual review required)");
const pairs = [];
for (let i = 0; i < functions.length; i += 1) {
  if (functions[i].shape.length < MIN_SHAPE_TOKENS) continue;
  for (let j = i + 1; j < functions.length; j += 1) {
    if (functions[j].shape.length < MIN_SHAPE_TOKENS || functions[i].file === functions[j].file) continue;
    const score = similarity(functions[i].shape, functions[j].shape);
    if (score >= MIN_SIMILARITY) pairs.push({ score, left: functions[i], right: functions[j] });
  }
}
for (const pair of pairs.sort((a, b) => b.score - a.score).slice(0, MAX_PAIRS)) {
  console.log(
    `${pair.score.toFixed(3)} ${pair.left.file}:${pair.left.line} ${pair.left.name} <> ${pair.right.file}:${pair.right.line} ${pair.right.name}`,
  );
}
console.log(`similarShapePairs=${pairs.length}`);
