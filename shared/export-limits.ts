// export-limits.ts —— 导出文件字节上限的单一来源（前端裁剪与 /api/admin/exports 校验共用）。
// D1 官方限制：Maximum string, BLOB or table row size = 2,000,000 bytes（developers.cloudflare.com/d1/platform/limits）。
// 导出内容与 file_name/format/size_bytes/created_at 同行存储，预留 100KB 给其余列，避免边界区间 INSERT 失败返回 500（#667）。
export const D1_MAX_ROW_BYTES = 2_000_000;
export const EXPORT_MAX_CONTENT_BYTES = 1_900_000;
