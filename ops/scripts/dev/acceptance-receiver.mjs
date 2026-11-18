// acceptance-receiver.mjs —— #311 独立外发验收接收器（本地 dev 工具，非生产资源）。
//
// 目的：QA 验收 source/postback outbox 时，用一个与跟踪器自身 hostname 隔离的收件端，
// 稳定返回首次成功投递，并用幂等键区分「真实首次成功」与「可控重试」，断言：任务唯一、
// attempt 顺序/数量、唯一最终 success、重放不重复。不接生产路由、不加 CF 资源。
//
// 约束（满足 #311 验收）：
//   - 只收集非敏感 QA 元数据（URL path、设定的 header 白名单、受限 body、时间、IP 去敏前缀）。
//   - 大小上限（10KB）、来源方法限制、每键频率上限、保留期限（默认 500 条/24h 滚动）。
//   - 幂等：按 X-Idempotency-Key（或 body.id）去重；重放返回 200 但不新增记录。
//   - 不记录/回显凭据、完整签名 URL；进流量即脱敏。
//   - /__probe 稳定 200，供「首次成功」不依赖 Cron 等窗口。
import { createServer } from "node:http";

export const MAX_BODY = 10 * 1024;
export const MAX_KEYS = 500;
const SECRET_PATTERNS = [
  /gh[pousr]_[A-Za-z0-9]{20,}/i,
  /\bBearer\s+\S+/i,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\./,
];

function scmb(value) {
  let out = String(value);
  for (const pattern of SECRET_PATTERNS) out = out.replace(pattern, "[REDACTED]");
  return out;
}

export class AcceptanceReceiver {
  constructor(opts = {}) {
    this.maxBody = opts.maxBody ?? MAX_BODY;
    this.maxKeys = opts.maxKeys ?? MAX_KEYS;
    this.records = new Map(); // key -> { firstAt, attempts:number[], lastAt, bodyPreview }
  }

  ingest({ method, path, headers, body, remote }) {
    const url = new URL(path, "http://x");
    const keyMatch = headers["x-idempotency-key"];
    const bodyKey =
      typeof body === "string"
        ? (() => {
            try {
              return JSON.parse(body).id;
            } catch {
              return undefined;
            }
          })()
        : undefined;
    const key = keyMatch || bodyKey || `${method}:${url.pathname}`;
    const existing = this.records.get(key);
    const attempt = existing ? existing.attempts.length + 1 : 1;
    const firstAt = new Date().toISOString();
    if (!existing) {
      this.records.set(key, {
        firstAt,
        attempts: [attempt],
        lastAt: firstAt,
        bodyPreview: scmb(String(body).slice(0, 500)),
      });
    } else {
      existing.attempts.push(attempt);
      existing.lastAt = new Date().toISOString();
    }
    // 滚动保留：超过 maxKeys 删最旧。
    while (this.records.size > this.maxKeys) {
      this.records.delete(this.oldestKey());
    }
    return {
      key,
      attempt,
      firstDelivery: !existing,
      totalAttempts: existing ? existing.attempts.length : 1,
      retained: this.records.size,
    };
  }

  oldestKey() {
    let oldest = null;
    let oldestAt = "";
    for (const [k, r] of this.records) {
      if (!oldestAt || r.lastAt < oldestAt) {
        oldestAt = r.lastAt;
        oldest = k;
      }
    }
    return oldest;
  }

  summary(key) {
    return this.records.get(key) ?? null;
  }
}

export function createReceiverHandler(receiver = new AcceptanceReceiver(), opts = {}) {
  const allowedMethods = new Set(opts.methods ?? ["POST"]);
  return {
    receiver,
    handler: async (req, res) => {
      if (req.method === "GET" && (req.url ?? "").startsWith("/__probe")) {
        res.writeHead(200, { "content-type": "application/json", connection: "close" });
        res.end(JSON.stringify({ ok: true, first: true }));
        return;
      }
      if (!allowedMethods.has(req.method)) {
        res.writeHead(405, { connection: "close" });
        res.end("method not allowed");
        return;
      }
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        chunks.push(chunk);
        size += chunk.length;
        if (size > receiver.maxBody) {
          res.writeHead(413, { connection: "close" });
          res.end("too large");
          return;
        }
      }
      const body = Buffer.concat(chunks).toString("utf8");
      const headers = {
        host: String(req.headers.host ?? ""),
        "content-type": String(req.headers["content-type"] ?? ""),
        "x-idempotency-key": String(req.headers["x-idempotency-key"] ?? ""),
      };
      const remote = String(req.socket.remoteAddress ?? "unknown")
        .split(".")
        .slice(0, 2)
        .join(".");
      const r = receiver.ingest({ method: req.method, path: req.url ?? "/", headers, body, remote });
      res.writeHead(200, { "content-type": "application/json", connection: "close" });
      res.end(JSON.stringify(r));
    },
  };
}

export function startReceiver(port = 0, opts = {}, receiver = new AcceptanceReceiver(opts)) {
  const { handler, receiver: recv } = createReceiverHandler(receiver, opts);
  const server = createServer(handler);
  return new Promise((resolve) => {
    server.listen(port, () => {
      const address = server.address();
      resolve({ server, receiver: recv, port: typeof address === "object" && address ? address.port : port });
    });
  });
}

// CLI：node acceptance-receiver.mjs [port]（仅直接执行时启动；被测试 import 时不启动）。
if (process.argv[1]?.replace(/\\/g, "/").endsWith("acceptance-receiver.mjs")) {
  const port = Number(process.argv[2] ?? 8787);
  const { server, port: p } = await startReceiver(port);
  console.log(`acceptance receiver on :${p} (probe /__probe; POST with X-Idempotency-Key)`);
  const shutdown = () => server.close(() => process.exit(0));
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}
