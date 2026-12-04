/**
 * testing/zip-fixture.ts —— 测试辅助：在内存里构造合法 ZIP 字节（store/deflate）。
 * 仅供 vitest 使用；构造逻辑与 src/lib/landing-site/zip.ts 的解析独立，互不依赖。
 */

export interface ZipFixtureEntry {
  path: string;
  content: Uint8Array | string;
  /** 0=store，8=deflate。默认 store；deflate 用原生 CompressionStream('deflate-raw')。 */
  method?: 0 | 8;
}

const enc = new TextEncoder();

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

async function deflateRaw(bytes: Uint8Array): Promise<Uint8Array> {
  const out = await new Response(
    new Blob([bytes]).stream().pipeThrough(new CompressionStream("deflate-raw")),
  ).arrayBuffer();
  return new Uint8Array(out);
}

function writeU16(out: DataView, offset: number, value: number) {
  out.setUint16(offset, value, true);
}
function writeU32(out: DataView, offset: number, value: number) {
  out.setUint32(offset, value, true);
}

/** 构造一个含中央目录的 ZIP 字节序列。 */
export async function buildZip(entries: ZipFixtureEntry[]): Promise<Uint8Array> {
  const prepared = await Promise.all(
    entries.map(async (entry) => {
      const raw = typeof entry.content === "string" ? enc.encode(entry.content) : entry.content;
      const method = entry.method ?? 0;
      const data = method === 8 ? await deflateRaw(raw) : raw;
      const name = enc.encode(entry.path);
      return { name, raw, data, method, crc: crc32(raw) };
    }),
  );

  let offset = 0;
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  for (const entry of prepared) {
    const local = new Uint8Array(30 + entry.name.length);
    const view = new DataView(local.buffer);
    writeU32(view, 0, 0x04034b50);
    writeU16(view, 4, 20);
    writeU32(view, 8, entry.method);
    writeU32(view, 14, entry.crc);
    writeU32(view, 18, entry.data.length);
    writeU32(view, 22, entry.raw.length);
    writeU16(view, 26, entry.name.length);
    local.set(entry.name, 30);
    localParts.push(local, entry.data);

    const central = new Uint8Array(46 + entry.name.length);
    const cview = new DataView(central.buffer);
    writeU32(cview, 0, 0x02014b50);
    writeU16(cview, 4, 20);
    writeU16(cview, 6, 20);
    writeU32(cview, 10, entry.method);
    writeU32(cview, 16, entry.crc);
    writeU32(cview, 20, entry.data.length);
    writeU32(cview, 24, entry.raw.length);
    writeU16(cview, 28, entry.name.length);
    writeU32(cview, 42, offset);
    central.set(entry.name, 46);
    centralParts.push(central);
    offset += local.length + entry.data.length;
  }

  const localBlob = concatBytes(localParts);
  const centralBlob = concatBytes(centralParts);
  const eocd = new Uint8Array(22);
  const eview = new DataView(eocd.buffer);
  writeU32(eview, 0, 0x06054b50);
  writeU16(eview, 8, prepared.length);
  writeU16(eview, 10, prepared.length);
  writeU32(eview, 12, centralBlob.length);
  writeU32(eview, 16, localBlob.length);

  return concatBytes([localBlob, centralBlob, eocd]);
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let cursor = 0;
  for (const part of parts) {
    out.set(part, cursor);
    cursor += part.length;
  }
  return out;
}
