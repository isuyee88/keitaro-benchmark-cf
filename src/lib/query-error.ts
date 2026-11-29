// src/lib/query-error.ts —— E03 #618：只读报表/日志查询未知失败的公开安全映射。
//
// 只用于「未知资源/服务失败」catch：把 e.message 换成稳定 code + 既有公开兜底文案 +
// 可关联标识。HTTP 状态（502）与各端点既有 400/已知上限/成功/下载响应全部保留不做改动。
// 关联标识优先复用 Cloudflare 请求头 cf-ray（先做格式与长度校验，绝不回显未验证头值），
// 否则生成有界 UUID。诊断日志只记录固定路由/操作、稳定 code 与关联 ID；
// 不记录原始异常 message/stack、SQL、token、IP、查询串或路径参数。
// 注意：本批次调用点均为无路径参数的固定只读路由，req.path 即固定 route；
// 若未来用于带参数路由，须改为传模板名。
export const QUERY_FAILED_CODE = "query_failed";
/** 各只读查询端点既有的公开兜底文案；保持不变，仅不再透出未知异常 message。 */
export const QUERY_FAILED_MESSAGE = "query failed";

/** cf-ray 形态：字母数字段 + '-' + 节点码；长度有界。未经此校验不得回显。 */
const CF_RAY_PATTERN = /^[A-Za-z0-9]{8,64}-[A-Za-z0-9]{2,8}$/;
const MAX_CF_RAY_LENGTH = 80;

export interface QueryErrorContext {
  req: {
    header(name: string): string | undefined;
    method: string;
    path: string;
  };
}

export interface SafeQueryErrorEnvelope {
  code: string;
  error: string;
  request_id: string;
}

export function safeQueryError(c: QueryErrorContext): SafeQueryErrorEnvelope {
  const rawRay = c.req.header("cf-ray");
  const requestId =
    rawRay !== undefined && rawRay.length <= MAX_CF_RAY_LENGTH && CF_RAY_PATTERN.test(rawRay)
      ? rawRay
      : crypto.randomUUID();
  console.warn({
    event: "query_error",
    code: QUERY_FAILED_CODE,
    requestId,
    method: c.req.method,
    route: c.req.path,
  });
  return { code: QUERY_FAILED_CODE, error: QUERY_FAILED_MESSAGE, request_id: requestId };
}
