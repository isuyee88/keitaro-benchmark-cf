// edge-fp.ts —— #881 Phase 3：管理端边缘首屏预注入（Edge First-Paint）。
//
// 目标：纯客户端 SPA 首帧是空壳，首屏会发起一串串行 /api/admin/*（及 /api/runtime/*、
// /api/branding）请求。这里在 Worker 返回 index.html 首文档时，把「非敏感的公共展示配置」
// 序列化进内联 `window.__DSH_INITIAL__`，让前端 bootstrap 首帧即读到，减少对应首屏请求。
//
// 安全边界（硬约束）：
//   - 只承载公开展示配置：currency / timezone / moneyDecimals / branding(logo/favicon 元数据)。
//   - 绝不含 token、密钥、PII、运营配置（自定义公式等仍走受鉴权的 /api/admin/*）。
//   - 序列化时转义 `<`（\u003c），防止内联内容过早闭合 </script> 造成 HTML 注入。
//
// 回退：新增 env `EDGE_FP_INJECTION`（默认开；设为 false/0/off 立即回退，不做内联注入）。
//   —— 只改动管理端首屏文档，不触碰 302/点击路径。
import type { Env } from "../types";
import type { RuntimeSettings } from "./runtime-settings";
import { BRANDING_KINDS, brandingUrl, readAsset, toMeta } from "./branding";

/** 非敏感品牌资产元数据投影（仅公开 url/mime/size/etag，不含 data 本体）。 */
export interface EdgeFpAssetMeta {
  url: string;
  mime: string;
  size: number;
  etag: string;
  updatedAt: string;
}

export interface EdgeFpBranding {
  logo?: EdgeFpAssetMeta;
  favicon?: EdgeFpAssetMeta;
}

export interface EdgeFpPayload {
  currency?: string;
  timezone?: string;
  moneyDecimals?: number;
  branding?: EdgeFpBranding;
}

/** 内联全局变量名（前端与后端共享契约；改动须同步 web/src/lib/bootstrap.ts）。 */
export const EDGE_FP_INITIAL_KEY = "__DSH_INITIAL__";

const DISABLED_VALUES = new Set(["false", "0", "off", "no"]);

/**
 * EDGE_FP_INJECTION 回退开关：默认开启；显式 false/0/off/no 时关闭内联注入。
 * 缺失或空串 → 开（新功能默认上线，回退只需在控制台把变量设为 false）。
 */
export function isEdgeFpInjectionEnabled(env: { EDGE_FP_INJECTION?: string }): boolean {
  const v = env.EDGE_FP_INJECTION;
  if (v === undefined || v === "") return true;
  return !DISABLED_VALUES.has(v.toLowerCase());
}

/** 安全序列化：只含非敏感公开展示配置；转义 `<` 防止内联内容注入/提前闭合。 */
export function safeSerializeEdgeFp(payload: EdgeFpPayload): string {
  return JSON.stringify(payload).replace(/</g, "\\u003c");
}

/** 生成内联 `window.__DSH_INITIAL__` 脚本（注入到 </head> 前）。 */
export function edgeFpInlineScript(payload: EdgeFpPayload): string {
  return `<script>window.${EDGE_FP_INITIAL_KEY} = ${safeSerializeEdgeFp(payload)};\u003c/script>`;
}

/** 从运行时设置 + 品牌 KV 组装非敏感首屏载荷；任何读取失败都 fail-open（该段缺省，不阻断）。 */
export async function collectEdgeFp(env: Env, settings: RuntimeSettings): Promise<EdgeFpPayload> {
  const payload: EdgeFpPayload = {
    currency: settings.main.currency,
    timezone: settings.main.reportTimezone,
    moneyDecimals: settings.main.moneyDecimals,
  };
  try {
    const [logo, favicon] = await Promise.all(BRANDING_KINDS.map((kind) => readAsset(env.LANDING_PAGE_CACHE, kind)));
    const branding: EdgeFpBranding = {};
    if (logo) branding.logo = toMeta(logo);
    if (favicon) branding.favicon = toMeta(favicon);
    payload.branding = branding;
  } catch {
    // 品牌 KV 读取失败不阻断展示配置注入。
  }
  return payload;
}
