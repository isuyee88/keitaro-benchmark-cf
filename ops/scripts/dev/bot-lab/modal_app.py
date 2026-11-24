"""Task 13 —— Modal 批量运行（M4 验证工具，只交付工具不改判定/策略）。

把本机 Playwright 代理矩阵（run-local.mjs）搬到 Modal 云端批量执行，输出同一份
JSONL schema（见 run-local.mjs 的 validateRecord）。本脚本是纯验证工具：只读目标页
Navigation Timing 与 /api/collect/ping 的 200 JSON 边缘元数据，不写 DB/DO/AE。

用法（smoke）：
  python -m modal run ops/scripts/dev/bot-lab/modal_app.py \
    --client playwright --network direct --runs 1 --target https://p.isuyee.com/

代理端点经环境变量 BOT_LAB_PROXY_URL 传入（credentials 不进命令行、不打印）。
real-chrome 暂时映射到 Playwright Chromium（本文件内已注明，见下）；node-fetch / curl
在沙箱内用 Python 标准库 urllib 完成 TTFB + ping 测量（无 curl 二进制依赖）。
"""

import json
import math
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

import modal

app = modal.App("bot-lab-matrix")

image = (
    modal.Image.debian_slim(python_version="3.12")
    .pip_install("playwright")
    .run_commands("playwright install --with-deps chromium")
)

CLIENTS = ["real-chrome", "playwright", "node-fetch", "curl"]
NETWORKS = ["direct", "dc-same-city", "dc-cross-region", "residential"]
PING_SAMPLES = 3
NAV_KEYS = ["dns", "connect", "tls", "ttfb", "response"]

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


def edge_from_ping_body(body):
    zero = {k: None for k in ("clientTcpRtt", "clientQuicRtt", "httpProtocol", "colo", "asn", "asOrganization")}
    if not isinstance(body, dict):
        return zero

    def num(v):
        return v if isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) else None

    def s(v):
        return v if isinstance(v, str) and v else None

    asn = body.get("asn")
    asn_str = None
    if isinstance(asn, int) and not isinstance(asn, bool):
        asn_str = str(asn)
    elif isinstance(asn, str) and asn:
        asn_str = asn
    return {
        "clientTcpRtt": num(body.get("clientTcpRtt")),
        "clientQuicRtt": num(body.get("clientQuicRtt")),
        "httpProtocol": s(body.get("httpProtocol")),
        "colo": s(body.get("colo")),
        "asn": asn_str,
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


# ---------------------------------------------------------------------------
# 云内 HTTP 客户端（urllib，标准库；支持 http/https 代理，与 direct 清空代理对齐）


def build_opener(proxy_url):
    handlers = []
    if proxy_url:
        handlers.append(urllib.request.ProxyHandler({"http": proxy_url, "https": proxy_url}))
    else:
        # 空 dict = 显式禁用代理（不清空环境变量继承，避免 Modal 沙箱代理污染 direct）。
        handlers.append(urllib.request.ProxyHandler({}))
    return urllib.request.build_opener(*handlers)


def fetch_ping_once(ping_url, opener):
    t0 = time.monotonic()
    try:
        req = urllib.request.Request(ping_url, headers={"Cache-Control": "no-store"}, method="GET")
        resp = opener.open(req, timeout=30)
    except urllib.error.HTTPError as e:
        return {"ms": (time.monotonic() - t0) * 1000, "status": e.code, "body": None}
    except Exception:
        return {"ms": None, "status": 0, "body": None}
    raw = b""
    try:
        raw = resp.read(1024 * 1024)
    except Exception:
        pass
    finally:
        try:
            resp.close()
        except Exception:
            pass
    status = getattr(resp, "status", 200) or 200
    body = None
    if status == 200:
        try:
            body = json.loads(raw.decode("utf-8"))
        except Exception:
            body = None
    return {"ms": (time.monotonic() - t0) * 1000, "status": status, "body": body}


def run_pings(ping_url, opener):
    out = [fetch_ping_once(ping_url, opener) for _ in range(PING_SAMPLES)]
    completed = [r for r in out if r.get("ms") is not None]
    not_found = any(r.get("status") == 404 for r in completed)
    ping = percentiles([r["ms"] for r in completed]) if (len(completed) == PING_SAMPLES and not not_found) else None
    edge = None
    for r in out:
        if r.get("status") == 200 and isinstance(r.get("body"), dict):
            edge = edge_from_ping_body(r["body"])
            break
    return ping, (edge if edge is not None else edge_from_ping_body(None))


def run_http_run(target, ping_url, proxy_url):
    """node-fetch / curl 的云内等价：urllib 墙钟 TTFB + ping。"""
    opener = build_opener(proxy_url)
    t0 = time.monotonic()
    resp = None
    try:
        resp = opener.open(urllib.request.Request(target, method="GET"), timeout=60)
    except urllib.error.HTTPError as e:
        resp = e
    except Exception as exc:
        raise RuntimeError(f"GET {redact(target)} failed: {type(exc).__name__}: {exc}") from exc
    ttfb_ms = (time.monotonic() - t0) * 1000
    if resp is not None:
        try:
            resp.read(1024 * 1024)  # 排空正文以近似 total 时间
        except Exception:
            pass
        finally:
            try:
                resp.close()
            except Exception:
                pass
    ping, edge = run_pings(ping_url, opener)
    nav = {"dns": None, "connect": None, "tls": None, "ttfb": round1(ttfb_ms), "response": None}
    return edge, nav, ping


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
    """单格矩阵的 N 次 run；返回 runs 条记录（与 run-local.mjs 同一 shape）。"""
    ping_url = urllib.parse.urljoin(target, "/api/collect/ping")
    run_id_prefix = f"botlab-modal-{time.time_ns()}"
    records = []
    for n in range(1, runs + 1):
        run_id = f"{run_id_prefix}-{n}"
        try:
            if client in ("playwright", "real-chrome"):
                edge, nav, ping = await browser_run(client, target, ping_url, proxy_url)
            elif client in ("node-fetch", "curl"):
                edge, nav, ping = run_http_run(target, ping_url, proxy_url)
            else:
                raise ValueError(f"unsupported client {client!r}")
            records.append(make_record(run_id, client, network, target, edge, nav, ping, "ok"))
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