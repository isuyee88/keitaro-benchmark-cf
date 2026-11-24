// tls-stack.ts —— 版本化 TLS 栈注册表（M2 检测层首个纯模块）。
// 供 Task 4 `evaluateBotEvidence` 用来标记脚本类（node/curl/python/go）的 TLS 指纹。
// 此处只做注册表与判定，不实现 bot 判定，也不接入 click 路由。
//
// 匹配纪律：只做精确字符串匹配，不做前缀/模糊匹配（防误报）。
// 注册表值来自生产 AE 数据实测采样：
//  - node cipher SHA1: kXrN3VEKDdzz2cPKTQaKzpxVTxQ= ；tls_lite: t1_3lbjct7o
//  - curl cipher SHA1: kTkJ+HAwBvIuoPFncb1wEDLcgfg= ；tls_lite: t1_xeygzhba
//  - python/go：暂无采样值，注册表条目留空，待模拟器采样后追加。

export type TlsStack = "node" | "curl" | "python" | "go" | "unknown";

export const TLS_STACK_VERSION = "tlsreg:v1";

/** `TLSClientCiphersSha1`（base64）→ TLS 栈。 */
const TLS_CIPHERS: Record<string, TlsStack> = {
  "kXrN3VEKDdzz2cPKTQaKzpxVTxQ=": "node",
  "kTkJ+HAwBvIuoPFncb1wEDLcgfg=": "curl",
};

/** `tls_lite` → TLS 栈。 */
const TLS_LITE: Record<string, TlsStack> = {
  t1_3lbjct7o: "node",
  t1_xeygzhba: "curl",
};

/**
 * 按优先级识别 TLS 栈：先看 `tlsClientCiphersSha1`，再看 `tls_lite`。
 * 接受任意类型的 `unknown` 输入；无法命中任一注册表时返回 `"unknown"`。
 */
export function detectTlsStack(input: { tlsClientCiphersSha1?: unknown; tls_lite?: unknown }): TlsStack {
  if (typeof input.tlsClientCiphersSha1 === "string") {
    const hit = TLS_CIPHERS[input.tlsClientCiphersSha1];
    if (hit !== undefined) return hit;
  }
  if (typeof input.tls_lite === "string") {
    const hit = TLS_LITE[input.tls_lite];
    if (hit !== undefined) return hit;
  }
  return "unknown";
}

/** 已知脚本栈（node/curl/python/go）为 true；unknown 为 false。 */
export function isScriptTlsStack(stack: TlsStack): boolean {
  return stack !== "unknown";
}
