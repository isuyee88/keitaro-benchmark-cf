#!/usr/bin/env node
/**
 * extract-decls.mjs —— TS 大文件拆分工具（保守「自闭合簇」抽取，v1）。
 *
 * 目的：把巨型单文件（EntityEditor / click.ts / admin.ts …）里**自闭合**的顶层声明簇
 * 机械地迁到新模块，并自动重连 import，代替手工搬移（#719/#753 代码瘦身配套）。
 *
 * 语义（v1，保守、先预演后落盘）：
 *   1) 从 `--decls a,b,c` 指定的顶层声明出发，BFS 收集其**传递私有依赖**（同文件顶层
 *      函数/常量/类/类型/接口/enum），得到「迁移簇」。
 *   2) 若簇引用到文件**仍保留**的顶层符号（跨簇依赖）→ 拒绝并列出符号，交回人工定边界。
 *   3) 新模块：簇内全部声明按依赖序写入并**整体导出**；簇用到的外部 import 一并带入
 *      （type import 保留 `type`）。
 *   4) 原文件：从源文件移除簇；只把「剩余代码仍引用的簇内符号」import 回来（私有依赖不
 *      回流，避免无用 import）；源文件原 import 保留（安全，绝不破缺）。
 *   5) 任何不确定一律预演（不写盘），`--yes` 才落盘。落盘后必须 `tsc --noEmit` + 原单测复核。
 *
 * 用法：
 *   node ops/scripts/dev/extract-decls.mjs --from <file> --decls a,b,c --to <newModule> [--yes]
 *
 * 限制（v1）：不做跨簇拆分、不做命名冲突改写、不回收原文件的失用 import（仅 warn 不阻断）。
 */
import { Project, Node, SyntaxKind } from "ts-morph";
import { existsSync, writeFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";

function arg(name, fallback = "") {
  const i = process.argv.indexOf("--" + name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}
const hasFlag = (name) => process.argv.includes("--" + name);

/** 顶层声明（函数/类/接口/type/enum/变量）的名字集合。 */
export function declaredNames(stmt) {
  if (Node.isVariableStatement(stmt)) return stmt.getDeclarations().map((d) => d.getName());
  if (
    Node.isFunctionDeclaration(stmt) ||
    Node.isClassDeclaration(stmt) ||
    Node.isInterfaceDeclaration(stmt) ||
    Node.isTypeAliasDeclaration(stmt) ||
    Node.isEnumDeclaration(stmt)
  ) {
    const name = stmt.getName?.();
    return name ? [name] : [];
  }
  return [];
}

/** 节点体内“作为引用”出现的标识符名（排除属性名/方法名/JSX 属性名/限定名右部）。 */
export function referencedIdentifiers(node) {
  const out = new Set();
  for (const id of node.getDescendantsOfKind(SyntaxKind.Identifier)) {
    const p = id.getParent();
    if (p && Node.isPropertyAccessExpression(p) && p.getNameNode() === id) continue;
    if (p && Node.isPropertyAssignment(p) && p.getNameNode() === id) continue;
    if (p && Node.isMethodDeclaration(p) && p.getNameNode() === id) continue;
    if (p && Node.isJsxAttribute(p) && p.getNameNode() === id) continue;
    if (p && Node.isQualifiedName(p) && p.getRight() === id) continue;
    out.add(id.getText());
  }
  return out;
}

/**
 * 计算迁移簇。
 * @returns {{ moved:Set, names:Set<string> }}
 */
export function computeCluster(sourceFile, declNames) {
  const localNameToStatement = new Map();
  for (const s of sourceFile.getStatements()) for (const n of declaredNames(s)) localNameToStatement.set(n, s);

  const missing = declNames.filter((n) => !localNameToStatement.has(n));
  if (missing.length) throw new Error("[extract] 声明不存在: " + missing.join(","));

  const moved = new Set();
  const names = new Set();
  const queue = [...declNames];
  const seen = new Set();
  while (queue.length) {
    const name = queue.shift();
    if (seen.has(name)) continue;
    seen.add(name);
    const stmt = localNameToStatement.get(name);
    if (!stmt) continue;
    moved.add(stmt);
    names.add(name);
    for (const ref of referencedIdentifiers(stmt)) if (localNameToStatement.has(ref) && !seen.has(ref)) queue.push(ref);
  }

  const crossRef = new Set();
  for (const stmt of moved)
    for (const ref of referencedIdentifiers(stmt))
      if (localNameToStatement.has(ref) && !names.has(ref)) crossRef.add(ref);
  if (crossRef.size)
    throw new Error(
      "[extract] 迁移簇非自闭合，交叉引用保留的顶层符号: " +
        [...crossRef].join(",") +
        "。请把这些符号也加入 --decls，或调整拆分边界。",
    );

  return { moved, names };
}

/**
 * 计算新模块需要的外部 import（具名/default/namespace），全部来自簇内引用。
 * @returns {Map<string, Map<string,{imported,typeOnly,isDefault?,isNamespace?,local?}>>}
 */
export function buildImports(sourceFile, moved) {
  const refs = new Set();
  for (const stmt of moved) for (const r of referencedIdentifiers(stmt)) refs.add(r);

  const out = new Map();
  for (const decl of sourceFile.getImportDeclarations()) {
    const module = decl.getModuleSpecifierValue();
    let slot = out.get(module);
    if (!slot) {
      slot = new Map();
      out.set(module, slot);
    }
    for (const spec of decl.getNamedImports()) {
      const local = spec.getName();
      if (!refs.has(local)) continue;
      const imported = spec.getAliasNode() ? spec.getAliasNode().getText() : spec.getName();
      slot.set(local, { local, imported, typeOnly: decl.isTypeOnly() || spec.isTypeOnly() });
    }
    const def = decl.getDefaultImport();
    if (def && refs.has(def.getText())) slot.set("__def:" + def.getText(), { isDefault: true, local: def.getText() });
    for (const ns of [decl.getNamespaceImport()].filter(Boolean)) {
      if (refs.has(ns.getText())) slot.set("__ns:" + ns.getText(), { isNamespace: true, local: ns.getText() });
    }
  }
  return out;
}

/** 让声明带 export：先剥掉既有 export/default，再恰好加一个 export。 */
function exportify(stmtText) {
  let t = stmtText.trimStart();
  t = t.replace(/^export\s+/, "").replace(/^default\s+/, "");
  if (/^(const|let|var)\b/.test(t)) t = t.replace(/^(const|let|var)\b/, "export $1");
  else t = "export " + t;
  return t;
}

/**
 * 组装新模块文本 + 计算「原文件需 import 回流的符号」。
 * @returns {{ newModule:string, importBack:string[] }}
 */
export function assemble(sourceFile, toPath, { moved, names }, newImports) {
  const toRel = "./" + relative(dirname(sourceFile.getFilePath()), toPath).replace(/\\/g, "/");

  const statements = [...moved].sort((a, b) => a.getStart() - b.getStart());
  const importLines = [];
  for (const [module, specs] of newImports) {
    const named = [...specs.values()].filter((v) => !v.isDefault && !v.isNamespace);
    const def = [...specs.values()].find((v) => v.isDefault);
    const ns = [...specs.values()].find((v) => v.isNamespace);
    if (def) importLines.push(`import ${def.local} from ${JSON.stringify(module)};`);
    if (ns) importLines.push(`import * as ${ns.local} from ${JSON.stringify(module)};`);
    if (named.length) {
      const body = named
        .map((v) => (v.typeOnly ? "type " : "") + (v.imported === v.local ? v.imported : `${v.imported} as ${v.local}`))
        .join(", ");
      importLines.push(`import { ${body} } from ${JSON.stringify(module)};`);
    }
  }
  const body = statements.map((s) => exportify(s.getFullText())).join("\n");
  const newModule = (importLines.length ? importLines.join("\n") + "\n\n" : "") + body.replace(/\n+$/, "\n");

  // 剩余代码仍引用的簇内符号 → import 回流（仅回流被使用的，避免无用 import）
  const remaining = sourceFile.getStatements().filter((s) => !moved.has(s));
  const remainingRefs = new Set();
  for (const s of remaining) for (const r of referencedIdentifiers(s)) remainingRefs.add(r);
  const importBack = [...names].filter((n) => remainingRefs.has(n));

  return { newModule, importBack, toRel };
}

function main() {
  const from = resolve(arg("from"));
  const to = resolve(arg("to"));
  const entryDecls = new Set(
    arg("decls")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
  );
  if (!from || !to || entryDecls.size === 0) {
    console.error("用法: node ops/scripts/dev/extract-decls.mjs --from <file> --decls a,b,c --to <newModule> [--yes]");
    process.exit(2);
  }
  if (!existsSync(from)) {
    console.error("[extract] 源文件不存在: " + from);
    process.exit(2);
  }
  if (existsSync(to)) {
    console.error("[extract] 目标已存在，拒绝覆盖: " + to);
    process.exit(2);
  }

  const project = new Project({ useInMemoryFileSystem: false });
  const sourceFile = project.addSourceFileAtPath(from);

  let cluster;
  try {
    cluster = computeCluster(sourceFile, [...entryDecls]);
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
  const newImports = buildImports(sourceFile, cluster.moved);
  const { newModule, importBack, toRel } = assemble(sourceFile, to, cluster, newImports);

  console.log("=== 将生成新模块 ===\n" + to + "\n" + newModule.replace(/^/gm, "  "));
  console.log("\n=== 原文件将插入 ===\n" + `import { ${importBack.join(", ")} } from ${JSON.stringify(toRel)};`);

  if (!hasFlag("yes")) {
    console.log("\n[extract] 以上为预演（未写盘）。确认后加 --yes 执行，随后跑 tsc --noEmit + 既有单测复核。");
    return;
  }
  writeFileSync(to, newModule);
  for (const s of cluster.moved) s.remove();
  if (importBack.length)
    sourceFile.insertStatements(0, `import { ${importBack.join(", ")} } from ${JSON.stringify(toRel)};`);
  sourceFile.saveSync();
  console.log("\n[extract] ✓ 已写盘。新模块: " + to);
}

if (process.argv[1] && import.meta.url === new URL("file:" + process.argv[1]).href) main();
