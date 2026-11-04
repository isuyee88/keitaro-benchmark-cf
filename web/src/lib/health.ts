import { apiFetch } from "./api";

export interface HealthResponse {
  status: string;
  version: string;
  ts: string;
  db?: string;
  environment?: string;
}

export function fetchHealth(): Promise<HealthResponse> {
  return apiFetch<HealthResponse>("/api/health");
}
