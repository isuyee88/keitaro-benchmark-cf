// 业务侧 M1 预留：冻结 token 载荷字段名（M2 起使用，勿改）
// ct3 token 只携带 offerId 等引用，不携带 destination。
// 新增/重排字段须走 migrate（token 版本号），勿直接改键——见 docs/90-PLAN.md §4.3。
export interface Ct3TokenPayload {
  clickId: string;
  campaignId: string;
  offerId: string;
  flowId: string;
  landingId: string;
  variant: string;
  issuedAt: string; // ISO8601
}

// Env 冻结：M1 骨架期先预留 KV binding 名（本地 mock 空实现即可）。
// 真正的 D1/AE/DO/KV binding 在 M2-M4 逐步挂上。
export interface Env {
  // Cloudflare bindings（wrangler.jsonc 声明）
  DB: D1Database;
  // 预留 KV binding 名（业务侧要求，M2 起挂）：
  DOMAIN_CONFIG_CACHE: KVNamespace;
  LANDING_PAGE_CACHE: KVNamespace;
  // 普通 vars
  ENVIRONMENT: string;
}