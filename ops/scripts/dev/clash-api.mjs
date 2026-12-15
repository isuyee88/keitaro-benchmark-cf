// clash-api.mjs —— Clash Verge / Mihomo 本地控制端小工具（探针脚本共用）。
//
// 用途：多国真实出口验证脚本需要临时把 Clash 切到 global 并选择节点；调用方必须恢复快照。
// secret 解析顺序：CLASH_SECRET → CLASH_CONFIG 文件 → %APPDATA% 下 Clash Verge 配置。
import { readFileSync } from "node:fs";
import { join } from "node:path";

export function parseClashSecret(yamlText) {
  const match = /^secret:\s*["']?([^\s"']+)["']?\s*$/m.exec(String(yamlText ?? ""));
  return match ? match[1] : "";
}

export function readLocalClashSecret(env = process.env) {
  if (env.CLASH_SECRET) return env.CLASH_SECRET;
  const candidates = [];
  if (env.CLASH_CONFIG) candidates.push(env.CLASH_CONFIG);
  if (env.APPDATA) {
    const dir = join(env.APPDATA, "io.github.clash-verge-rev.clash-verge-rev");
    candidates.push(join(dir, "config.yaml"), join(dir, "clash-verge.yaml"));
  }
  for (const file of candidates) {
    try {
      const secret = parseClashSecret(readFileSync(file, "utf8"));
      if (secret) return secret;
    } catch {
      /* try the next candidate */
    }
  }
  return "";
}

export function createClashClient({
  api = process.env.CLASH_API || "http://127.0.0.1:9097",
  secret = readLocalClashSecret(),
  fetchImpl = fetch,
} = {}) {
  if (!secret) throw new Error("未找到 Clash API secret（设置 CLASH_SECRET 或 CLASH_CONFIG）");
  const headers = { authorization: `Bearer ${secret}`, "content-type": "application/json" };
  const call = async (path, init = {}) => {
    const res = await fetchImpl(`${api}${path}`, { ...init, headers: { ...headers, ...(init.headers || {}) } });
    const text = await res.text();
    if (!res.ok) throw new Error(`${init.method || "GET"} ${path} -> ${res.status}: ${text.slice(0, 200)}`);
    return text ? JSON.parse(text) : null;
  };
  return {
    api,
    call,
    getMode: async () => (await call("/configs")).mode,
    getGlobal: async () => (await call("/proxies/GLOBAL")).now,
    setMode: (mode) => call("/configs", { method: "PATCH", body: JSON.stringify({ mode }) }),
    selectNode: (name) => call("/proxies/GLOBAL", { method: "PUT", body: JSON.stringify({ name }) }),
    snapshot: async () => ({ mode: (await call("/configs")).mode, node: (await call("/proxies/GLOBAL")).now }),
  };
}
