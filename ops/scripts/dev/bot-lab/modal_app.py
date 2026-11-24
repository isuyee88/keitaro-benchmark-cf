"""Task 13 —— Modal 批量运行（M4 验证工具，只交付工具不改判定/策略）。

把本机 Playwright 代理矩阵（run-local.mjs）搬到 Modal 云端批量执行，输出同一份
JSONL schema（见 run-local.mjs 的 validateRecord）。本脚本是纯验证工具：只读目标页
Navigation Timing 与 /api/collect/ping 的 200 JSON 边缘元数据，不写 DB/DO/AE。

用法（smoke）：
  python -m modal run ops/scripts/dev/bot-lab/modal_app.py \
    --client playwright --network direct --runs 1 --target https://p.isuyee.com/

客户端指纹（R8/R9）：云端用真实二进制保留 client 差异——
  - playwright / real-chrome：Playwright Chromium（real-chrome 暂映射到同一 Chromium，
    代码内注明；云端无本机 Chrome）。
  - curl：真实 curl 二进制（subprocess，`--proxy` 走代理，`-w` 取 time_starttransfer/time_total）。
  - node-fetch：真实 node 二进制 + undici@6（CommonJS `require("undici")`，`undici.fetch`
    显式传 ProxyAgent dispatcher，Node 18 也生效）。undici 装入 /opt/nodefetch，
    NODE_PATH=/opt/nodefetch/node_modules。
  不再使用 urllib 客户端 / curl_cffi（避免客户端坍缩为同一种 Python TLS 指纹）。

代理端点经环境变量 BOT_LAB_PROXY_URL 传入（credentials 不进 argv、不打印、不落盘）。
node-fetch 代理格若未真正走代理（require/ProxyAgent 失败）绝不静默直连，而是记
status:"error" + proxyApplied:false + stderr。
"""

import json
import math
import os
import re
import shutil
import subprocess
import sys
import time
import urllib.parse

import modal

app = modal.App("bot-lab-matrix")

image = (
    modal.Image.debian_slim(python_version="3.12")
    .apt_install("curl", "nodejs", "npm")
    .pip_install("playwright")
    .run_commands(
        "mkdir -p /opt/nodefetch && cd /opt/nodefetch && npm install undici@6",
        "playwright install --with-deps chromium",
    )
)

CLIENTS = ["real-chrome", "playwright", "node-fetch", "curl"]
NETWORKS = ["direct", "dc-same-city", "dc-cross-region", "residential"]
PING_SAMPLES = 3
NAV_KEYS = ["dns", "connect", "tls", "ttfb", "response"]
NODE_MODULES_DIR = "/opt/nodefetch/node_modules"

# 包装器 run-modal.mjs 按此标记从 stdout 抽取记录行。
MARKER = "BOT_LAB_JSON"
DEFAULT_TARGET = "https://p.isuyee.com/"


def round1(n):
    """与 JS Math.round(n*10)/10 对齐（非负毫秒值）。"""
    if not isinstance(n, (int, float)) or isinstance(n, bool) or not math.isfinite(n):
        return None
    return math.floor(n * 10 + 0.5) / 10


def percentiles(times):
    nums = [float(t) for t in (times or []) if isinstance(t, (int, float)) and not isinstance(t, bool) and math.isfinite(t)]
    if not nums:
        return None
    s = sorted(nums)
    mid = len(s) // 2
    return {
        "min": round1(s[0]),
        "median": round1(s[mid] if len(s) % 2 else (s[mid - 1] + s[mid]) / 2),
        "p95": round1(s[min(len(s) - 1, math.ceil(len(s) * 0.95) - 1)]),
    }


def _asn_to_str(v):
    """asn 归一化为字符串：接受字符串或有限数值（R7 端点返回字符串，两侧口径一致）。"""
    if isinstance(v, bool):
        return None
    if isinstance(v, int):
        return str(v)
    if isinstance(v, float) and math.isfinite(v):
        return str(int(v)) if v.is_integer() else str(v)
    if isinstance(v, str) and v:
        return v
    return None


def edge_from_ping_body(body):
    zero = {k: None for k in ("clientTcpRtt", "clientQuicRtt", "httpProtocol", "colo", "asn", "asOrganization")}
    if not isinstance(body, dict):
        return zero

    def num(v):
        return v if isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) else None

    def s(v):
        return v if isinstance(v, str) and v else None

    return {
        "clientTcpRtt": num(body.get("clientTcpRtt")),
        "clientQuicRtt": num(body.get("clientQuicRtt")),
        "httpProtocol": s(body.get("httpProtocol")),
        "colo": s(body.get("colo")),
        "asn": _asn_to_str(body.get("asn")),
        "asOrganization": s(body.get("asOrganization")),
    }


def edge_rtt_ms(edge):
    if not isinstance(edge, dict):
        return None
    http_protocol = edge.get("httpProtocol")
    client_tcp = edge.get("clientTcpRtt")
    use_quic = http_protocol == "HTTP/3" or client_tcp is None or client_tcp == 0
    value = edge.get("clientQuicRtt") if use_quic else client_tcp
    return value if isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value) else None


def compute_rtt(edge, ping_min):
    rtt = edge_rtt_ms(edge)
    if rtt is None or not (isinstance(ping_min, (int, float)) and math.isfinite(ping_min)):
        return None, None
    diff = round1(ping_min - rtt)
    ratio = round1(ping_min / rtt) if rtt > 0 else None
    return diff, ratio


def make_record(run_id, client, network, target, edge, nav, ping, status):
    edge = edge if isinstance(edge, dict) else {}
    ping_min = (ping or {}).get("min")
    diff, ratio = compute_rtt(edge, ping_min)
    return {
        "runId": run_id,
        "client": client,
        "network": network,
        "target": target,
        "colo": edge.get("colo"),
        "httpProtocol": edge.get("httpProtocol"),
        "clientTcpRtt": edge.get("clientTcpRtt"),
        "clientQuicRtt": edge.get("clientQuicRtt"),
        "asn": edge.get("asn"),
        "asOrganization": edge.get("asOrganization"),
        "nav": nav,
        "ping": ping,
        "rttDiffMs": diff,
        "rttRatio": ratio,
        "status": status,
    }


def redact(value):
    return re.sub(r"//[^/@\s]+@", "//***@", str(value))


def truncate(value, limit=500):
    if value is None:
        return None
    s = str(value)
    return s if len(s) <= limit else s[:limit] + "…(truncated)"


def clear_proxy_env(env):
    for k in ("HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy", "ALL_PROXY", "all_proxy", "NO_PROXY", "no_proxy"):
        env.pop(k, None)
    return env


class NodeFetchError(Exception):
    """node-fetch 子进程失败；proxy_applied 表示是否真正应用了代理。"""

    def __init__(self, message, proxy_applied):
        super().__init__(message)
        self.proxy_applied = proxy_applied


# ---------------------------------------------------------------------------
# curl 客户端：真实 curl 二进制


def curl_once(url, proxy_url, capture_body=False, timeout=90):
    cmd = ["curl", "-sS", "--max-time", str(timeout), "-o", "-" if capture_body else os.devnull]
    cmd += ["-w", "\n__WRITE__%{http_code}|%{time_starttransfer}|%{time_total}"]
    if proxy_url:
        cmd += ["--proxy", proxy_url, "--noproxy", ""]
    else:
        cmd += ["--noproxy", "*"]
    cmd.append(url)
    try:
        res = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout + 30)
    except Exception as exc:
        raise RuntimeError(f"curl subprocess failed: {type(exc).__name__}: {exc}") from exc
    if res.returncode != 0:
        raise RuntimeError(f"curl exited {res.returncode}: {redact(res.stderr)}")
    stdout = res.stdout or ""
    marker = "__WRITE__"
    i = stdout.rfind(marker)
    body_text = stdout[:i].strip() if i >= 0 else ""
    write_text = stdout[i + len(marker):].strip() if i >= 0 else stdout.strip()
    parts = write_text.split("|")
    http_code = 0
    time_starttransfer = 0.0
    time_total = 0.0
    if len(parts) >= 3:
        try:
            http_code = int(parts[0])
        except (ValueError, TypeError):
            http_code = 0
        try:
            time_starttransfer = float(parts[1])
        except (ValueError, TypeError):
            time_starttransfer = 0.0
        try:
            time_total = float(parts[2])
        except (ValueError, TypeError):
            time_total = 0.0
    body = None
    if capture_body and body_text:
        try:
            body = json.loads(body_text)
        except (json.JSONDecodeError, ValueError):
            body = None
    return {"http_code": http_code, "time_starttransfer": time_starttransfer, "time_total": time_total, "body": body}


def run_curl_run(target, ping_url, proxy_url):
    main = curl_once(target, proxy_url, capture_body=False)
    samples = []
    edge = None
    for _ in range(PING_SAMPLES):
        p = curl_once(ping_url, proxy_url, capture_body=True)
        samples.append({"ms": p["time_total"] * 1000, "status": p["http_code"]})
        if edge is None:
            edge = edge_from_ping_body(p["body"])
    not_found = any(s["status"] == 404 for s in samples)
    nav = {"dns": None, "connect": None, "tls": None, "ttfb": round1(main["time_starttransfer"] * 1000), "response": None}
    ping = percentiles([s["ms"] for s in samples]) if not not_found else None
    return (edge if edge is not None else edge_from_ping_body(None)), nav, ping


# ---------------------------------------------------------------------------
# node-fetch 客户端：真实 node 二进制 + undici@6（CJS，Node 18 也走 undici.fetch + ProxyAgent）

NODE_CLIENT_CODE = r"""
const target = process.env.BOT_LAB_TARGET_URL || "";
const pingUrl = process.env.BOT_LAB_PING_URL || new URL("/api/collect/ping", target).href;
const proxy = process.env.BOT_LAB_PROXY_URL || "";
const round1 = (n) => Math.round(n * 10) / 10;
const pct = (a) => {
  const s = [...a].sort((x, y) => x - y);
  const m = Math.floor(s.length / 2);
  return {
    min: round1(s[0]),
    median: round1(s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2),
    p95: round1(s[Math.min(s.length - 1, Math.ceil(s.length * 0.95) - 1)]),
  };
};

(async () => {
  let undici;
  try {
    undici = require("undici");
  } catch (err) {
    console.error("undici require failed: " + String((err && err.message) || err));
    process.exit(2);
  }
  let dispatcher;
  if (proxy) {
    try {
      dispatcher = new undici.ProxyAgent(proxy);
    } catch (err) {
      console.error("ProxyAgent construct failed: " + String((err && err.message) || err));
      process.exit(3);
    }
  }
  const fetchOpts = { redirect: "follow" };
  if (dispatcher) fetchOpts.dispatcher = dispatcher;
  async function pings() {
    const out = [];
    for (let i = 0; i < 3; i++) {
      const t0 = Date.now();
      try {
        const res = await undici.fetch(pingUrl, { ...fetchOpts, cache: "no-store" });
        let body = null;
        if (res.status === 200) {
          try { body = await res.json(); } catch (_) {}
        }
        out.push({ ms: Date.now() - t0, status: res.status, body });
      } catch (err) {
        out.push({ ms: null, error: String((err && err.message) || err) });
      }
    }
    return out;
  }
  try {
    const t0 = Date.now();
    const res = await undici.fetch(target, fetchOpts);
    const ttfb = Date.now() - t0;
    const p = await pings();
    const completed = p.filter((x) => x.ms != null);
    const ok = completed.length === 3 && !completed.some((x) => x.status === 404);
    const ping = ok ? pct(completed.map((x) => x.ms)) : null;
    const first200 = p.find((x) => x.status === 200 && x.body && typeof x.body === "object");
    console.log(JSON.stringify({ ttfb: round1(ttfb), edge: first200 ? first200.body : null, ping }));
  } catch (err) {
    console.error(String((err && err.message) || err));
    process.exit(1);
  }
})();
"""


def run_node_fetch_run(target, ping_url, proxy_url):
    """返回 (edge, nav, ping, proxy_applied, stderr_text)。

    代理格绝不静默直连：require("undici") 失败 → NodeFetchError(proxy_applied=False)；
    ProxyAgent 构造失败 → NodeFetchError(proxy_applied=False)；fetch 实际失败 →
    NodeFetchError(proxy_applied=True)（代理已应用但请求失败）。
    """
    node_bin = shutil.which("node") or shutil.which("nodejs")
    if not node_bin:
        raise RuntimeError("node binary not found in image (apt_install nodejs?)")
    env = clear_proxy_env(os.environ.copy())
    env["NODE_PATH"] = NODE_MODULES_DIR
    env["BOT_LAB_TARGET_URL"] = target
    env["BOT_LAB_PING_URL"] = ping_url
    env["BOT_LAB_PROXY_URL"] = proxy_url or ""
    try:
        res = subprocess.run([node_bin, "-e", NODE_CLIENT_CODE], capture_output=True, text=True, timeout=120, env=env)
    except Exception as exc:
        raise NodeFetchError(f"node subprocess failed: {type(exc).__name__}: {exc}", bool(proxy_url)) from exc
    stderr = (res.stderr or "").strip()
    if res.returncode == 2:
        raise NodeFetchError(f"undici require failed: {stderr[:400]}", proxy_applied=False)
    if res.returncode == 3:
        raise NodeFetchError(f"ProxyAgent construct failed: {stderr[:400]}", proxy_applied=False)
    if res.returncode != 0:
        raise NodeFetchError(f"fetch failed (exit {res.returncode}): {stderr[:400]}", proxy_applied=bool(proxy_url))
    line = next((l for l in reversed((res.stdout or "").strip().splitlines()) if l.strip()), "")
    parsed = json.loads(line)
    return (
        edge_from_ping_body(parsed.get("edge")),
        {"dns": None, "connect": None, "tls": None, "ttfb": round1(parsed.get("ttfb")), "response": None},
        (parsed.get("ping") or None),
        bool(proxy_url),
        stderr,
    )


# ---------------------------------------------------------------------------
# 云内浏览器客户端（Playwright Chromium；real-chrome 暂映射到同一 Chromium）


async def measure_ping_in_page(page, ping_url):
    results = await page.evaluate(
        """async (url) => {
            const out = [];
            for (let i = 0; i < 3; i++) {
                const t0 = performance.now();
                try {
                    const res = await fetch(url, { cache: "no-store", redirect: "follow" });
                    let body = null;
                    if (res.status === 200) {
                        try { body = await res.json(); } catch (_) {}
                    }
                    out.push({ ms: performance.now() - t0, status: res.status, body });
                } catch (err) {
                    out.push({ ms: null, error: String((err && err.message) || err) });
                }
            }
            return out;
        }""",
        ping_url,
    )
    completed = [r for r in (results or []) if isinstance(r, dict) and r.get("ms") is not None]
    not_found = any(r.get("status") == 404 for r in completed)
    ping = percentiles([r["ms"] for r in completed]) if (len(completed) == PING_SAMPLES and not not_found) else None
    edge = None
    for r in results or []:
        if isinstance(r, dict) and r.get("status") == 200 and isinstance(r.get("body"), dict):
            edge = edge_from_ping_body(r["body"])
            break
    return ping, (edge if edge is not None else edge_from_ping_body(None))


async def browser_run(client, target, ping_url, proxy_url):
    from playwright.async_api import async_playwright

    # real-chrome：云端无本机 Chrome，暂映射到 Playwright Chromium（任务裁决；记录差异见报告）。
    _ = client
    async with async_playwright() as p:
        browser = await p.chromium.launch(headless=True, proxy={"server": proxy_url} if proxy_url else None)
        try:
            context = await browser.new_context(ignore_https_errors=True)
            try:
                page = await context.new_page()
                await page.goto(target, wait_until="domcontentloaded", timeout=30000)
                nav_raw = await page.evaluate(
                    """() => {
                        const entry = performance.getEntriesByType("navigation")[0];
                        if (!entry) return null;
                        const diff = (a, b) =>
                            (typeof a === "number" && typeof b === "number" && a >= 0 && b >= 0 ? b - a : null);
                        return {
                            dns: diff(entry.domainLookupStart, entry.domainLookupEnd),
                            connect: diff(entry.connectStart, entry.connectEnd),
                            tls: entry.secureConnectionStart > 0 ? diff(entry.secureConnectionStart, entry.connectEnd) : 0,
                            ttfb: diff(entry.startTime, entry.responseStart),
                            response: diff(entry.responseStart, entry.responseEnd),
                        };
                    }"""
                )
                nav = None
                if isinstance(nav_raw, dict):
                    nav = {k: (round1(nav_raw.get(k)) if isinstance(nav_raw.get(k), (int, float)) else None) for k in NAV_KEYS}
                ping, edge = await measure_ping_in_page(page, ping_url)
                return edge, nav, ping
            finally:
                await context.close()
        finally:
            await browser.close()


@app.function(image=image, timeout=900)
async def run_cell(client: str, network: str, proxy_url: str, target: str, runs: int) -> list[dict]:
    """单格矩阵的 N 次 run；返回 runs 条记录（与 run-local.mjs 同一 shape）。

    node-fetch 记录额外带 proxyApplied / stderr 两个 Modal 侧元数据字段
    （validateRecord 对未知键宽容，不破坏共享 schema）。
    """
    ping_url = urllib.parse.urljoin(target, "/api/collect/ping")
    run_id_prefix = f"botlab-modal-{time.time_ns()}"
    records = []
    for n in range(1, runs + 1):
        run_id = f"{run_id_prefix}-{n}"
        try:
            extra = {}
            if client in ("playwright", "real-chrome"):
                edge, nav, ping = await browser_run(client, target, ping_url, proxy_url)
            elif client == "node-fetch":
                edge, nav, ping, proxy_applied, stderr_text = run_node_fetch_run(target, ping_url, proxy_url)
                extra = {"proxyApplied": proxy_applied, "stderr": truncate(redact(stderr_text)) if stderr_text else None}
            elif client == "curl":
                edge, nav, ping = run_curl_run(target, ping_url, proxy_url)
            else:
                raise ValueError(f"unsupported client {client!r}")
            rec = make_record(run_id, client, network, target, edge, nav, ping, "ok")
            rec.update(extra)
            records.append(rec)
        except NodeFetchError as exc:
            print(f"[modal run_cell] error {redact(client)}/{redact(network)} #{n}: {redact(exc)}", file=sys.stderr, flush=True)
            rec = make_record(run_id, client, network, target, None, None, None, "error")
            rec["proxyApplied"] = exc.proxy_applied
            rec["stderr"] = truncate(redact(str(exc)), 500)
            records.append(rec)
        except Exception as exc:
            # 不在错误里打印代理凭据。
            print(f"[modal run_cell] error {redact(client)}/{redact(network)} #{n}: {redact(exc)}", file=sys.stderr, flush=True)
            records.append(make_record(run_id, client, network, target, None, None, None, "error"))
    return records


@app.local_entrypoint()
def main(client: str, network: str, target: str = DEFAULT_TARGET, runs: int = 1):
    if client not in CLIENTS:
        raise SystemExit(f'unknown client "{client}" (expected {", ".join(CLIENTS)})')
    if network not in NETWORKS:
        raise SystemExit(f'unknown network "{network}" (expected {", ".join(NETWORKS)})')
    if runs < 1:
        raise SystemExit(f'invalid --runs "{runs}"')

    # 代理凭证只经环境变量流转：不进 argv、不打印、不落盘。
    proxy_url = (os.environ.get("BOT_LAB_PROXY_URL") or "").strip()
    if network == "direct":
        proxy_url = ""

    records = run_cell.remote(client=client, network=network, proxy_url=proxy_url, target=target, runs=runs)
    for rec in records:
        print(f"{MARKER} {json.dumps(rec, separators=(',', ':'))}", flush=True)