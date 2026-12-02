import { apiFetch } from "./api";

/** Workers 部署元数据（src/routes/health.ts:18-20，仅当 CF_VERSION_METADATA 绑定存在时返回）。 */
export interface CloudflareVersion {
  id: string;
  tag: string;
  timestamp: string;
}

export interface HealthResponse {
  status: string;
  version: string;
  ts: string;
  db?: string;
  environment?: string;
  /** 与线上部署身份一致的元数据；无绑定/测试环境缺省（#541 D09 账户版本对账）。 */
  cloudflareVersion?: CloudflareVersion;
}

export function fetchHealth(): Promise<HealthResponse> {
  return apiFetch<HealthResponse>("/api/health");
}
