/**
 * landing-site/zip.ts —— 零运行时依赖的 ZIP 解包器（#543 K2）。
 *
 * 仓库无既有 zip 能力、package.json 无 zip 依赖，因此这里用 Worker/Node 内置能力实现：
 * 手工解析 ZIP 中央目录（End Of Central Directory + Central Directory File Header），
 * 对 store(0) 直拷、deflate(8) 用原生 DecompressionStream('deflate-raw') 解压。
 * 不引入新依赖，覆盖 web 落地页 ZIP 的绝大多数形态。
 */

import { contentTypeFor, normalizeSitePath, MAX_SITE_FILE_BYTES, MAX_SITE_TOTAL_BYTES } from "./paths";

/** 中央目录里单个文件条目（解包所需字段）。 */
export interface ZipEntry {
  path: string;
  method: number; // 0=stored, 8=deflate
  compressedSize: number;
  uncompressedSize: number;
  dataBegin: number; // 源数组内压缩数据起始偏移
}

/** 已通过路径/类型/大小校验、可直接落 KV 的解包产物。 */
export interface UnpackedFile {
  path: string;
  type: string;
  bytes: Uint8Array;
}

/** 被跳过的条目及原因（type=非白名单扩展名仅跳过不阻断上传；其余阻断）。 */
export interface SkippedEntry {
  path: string;
  reason: "unsafe_path" | "type" | "oversize" | "inflate";
  /** 附加说明（如聚合超限、解压被拒），供回执/日志使用。 */
  detail?: string;
}

export interface UnpackResult {
  files: UnpackedFile[];
  skipped: SkippedEntry[];
}

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;

const u16 = (view: DataView, offset: number) => view.getUint16(offset, true);
const u32 = (view: DataView, offset: number) => view.getUint32(offset, true);
const decoder = new TextDecoder();

/** 扫描文件尾部定位 EOCD，返回中央目录起始/大小与条目数；找不到返回 null。 */
function findCentralDirectory(bytes: Uint8Array): { offset: number; size: number; count: number } | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const start = Math.max(0, bytes.length - 65557);
  for (let i = bytes.length - 22; i >= start; i--) {
    if (u32(view, i) !== EOCD_SIGNATURE) continue;
    const count = u16(view, i + 10);
    const size = u32(view, i + 12);
    const offset = u32(view, i + 16);
    if (offset + size > i) continue; // 目录不能越过 EOCD
    return { offset, size, count };
  }
  return null;
}

/** 读取本地文件头，计算压缩数据起始偏移；不可读返回 -1。 */
function localDataBegin(bytes: Uint8Array, localOffset: number): number {
  if (localOffset + 30 > bytes.length) return -1;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (u32(view, localOffset) !== LOCAL_SIGNATURE) return -1;
  const nameLen = u16(view, localOffset + 26);
  const extraLen = u16(view, localOffset + 28);
  return localOffset + 30 + nameLen + extraLen;
}

/** 解析中央目录为条目列表；畸形目录提前截断，不抛（交由上层按资源缺失处理）。 */
function listEntries(bytes: Uint8Array): ZipEntry[] {
  const central = findCentralDirectory(bytes);
  if (!central) return [];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const entries: ZipEntry[] = [];
  let pos = central.offset;
  const end = central.offset + central.size;
  for (let n = 0; n < central.count && pos + 46 <= end; n++) {
    if (u32(view, pos) !== CENTRAL_SIGNATURE) break;
    const method = u16(view, pos + 10);
    const compressedSize = u32(view, pos + 20);
    const uncompressedSize = u32(view, pos + 24);
    const nameLen = u16(view, pos + 28);
    const extraLen = u16(view, pos + 30);
    const commentLen = u16(view, pos + 32);
    const localHeaderOffset = u32(view, pos + 42);
    const nameBytes = bytes.subarray(pos + 46, pos + 46 + nameLen);
    const dataBegin = localDataBegin(bytes, localHeaderOffset);
    if (dataBegin >= 0 && nameBytes.length) {
      entries.push({
        path: decoder.decode(nameBytes),
        method,
        compressedSize,
        uncompressedSize,
        dataBegin,
      });
    }
    pos += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

/**
 * 解压单条：store 直拷；deflate 用原生 deflate-raw 流；其它方法抛错。
 * 对 deflate 做**真实输出预算校验**：流式累计实际解压字节，超过 maxBytes 立即中止（防 zip-bomb——
 * 声明 uncompressedSize 可被伪造为小值，但实际膨胀任意大）。
 */
async function inflateEntry(bytes: Uint8Array, entry: ZipEntry, maxBytes: number): Promise<Uint8Array> {
  const compressed = bytes.subarray(entry.dataBegin, entry.dataBegin + entry.compressedSize);
  if (entry.method === 0) return compressed.slice();
  if (entry.method === 8) {
    const reader = new Blob([compressed]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        void reader.cancel();
        throw new Error(`entry inflates beyond ${maxBytes} bytes (zip-bomb guard)`);
      }
      chunks.push(value);
    }
    return new Uint8Array(await new Blob(chunks).arrayBuffer());
  }
  throw new Error(`Unsupported ZIP compression method: ${entry.method}`);
}

/**
 * 解包 ZIP 为树状文件列表。
 * unsafe_path / oversize 条目会被记录（调用方据此决定是否整包拒绝）；
 * type（非白名单扩展名）仅跳过、不视为包级缺陷。
 */
export async function unpackZip(
  bytes: Uint8Array,
  maxFileBytes = MAX_SITE_FILE_BYTES,
  maxTotalBytes = MAX_SITE_TOTAL_BYTES,
): Promise<UnpackResult> {
  const files: UnpackedFile[] = [];
  const skipped: SkippedEntry[] = [];
  let inflatedTotal = 0;
  for (const entry of listEntries(bytes)) {
    const path = normalizeSitePath(entry.path);
    if (!path) {
      skipped.push({ path: entry.path, reason: "unsafe_path" });
      continue;
    }
    const type = contentTypeFor(path);
    if (!type) {
      skipped.push({ path, reason: "type" });
      continue;
    }
    if (entry.uncompressedSize > maxFileBytes) {
      skipped.push({ path, reason: "oversize" });
      continue;
    }
    let content: Uint8Array;
    try {
      content = await inflateEntry(bytes, entry, maxFileBytes);
    } catch {
      // 解压异常（含单条 zip-bomb 触发输出上限）→ 整包拒绝：声明可能被伪造且后端不得静默接受不完整站点。
      skipped.push({
        path,
        reason: "oversize",
        detail: "inflate rejected (oversize/invalid)",
      });
      return { files, skipped };
    }
    if (!content.length) continue;
    inflatedTotal += content.length;
    if (inflatedTotal > maxTotalBytes) {
      // 聚合解压总量超预算 → 整包拒绝（多小条 deflate 各自 < 单条上限、合计却超限的 zip-bomb）。
      skipped.push({
        path,
        reason: "oversize",
        detail: `total inflated exceeds ${maxTotalBytes}`,
      });
      return { files, skipped };
    }
    files.push({ path, type, bytes: content });
  }
  return { files, skipped };
}
