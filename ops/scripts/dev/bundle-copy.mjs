import ts from "typescript";

const DEV_COPY = [
  /\(F\d+(?:\/F\d+)*\)/,
  /issue #\d+/i,
  /persisted only/i,
  /consumed at runtime/i,
  /in this milestone/i,
  /未采集（F\d+）/,
];

/** Parse built JavaScript without executing it; inspect decoded literal text only. */
export function developmentCopyLeaks(source) {
  const file = ts.createSourceFile("bundle.js", source, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS);
  const strings = [];
  const visit = (node) => {
    if (
      ts.isStringLiteralLike(node) ||
      node.kind === ts.SyntaxKind.TemplateHead ||
      node.kind === ts.SyntaxKind.TemplateMiddle ||
      node.kind === ts.SyntaxKind.TemplateTail
    )
      strings.push(node.text);
    ts.forEachChild(node, visit);
  };
  visit(file);
  return DEV_COPY.flatMap((pattern) => {
    const value = strings.find((candidate) => pattern.test(candidate));
    return value ? [pattern.exec(value)[0]] : [];
  });
}
