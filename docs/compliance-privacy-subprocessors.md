# Compliance, Privacy, Subprocessor Inventory & Data Source Notices

> Covers Issue `#1198` (D12 Privacy & Compliance): **F7** (IP Intelligence Database License & Attribution Notice) and **F8** (Subprocessor Inventory, Data-Flow Map & DPA Governance Checklist).
> For Bot User-Agent catalog licenses (Arcjet `well-known-bots` and NGINX Ultimate Bad Bot Blocker), see [`docs/bot-ua-source-notices.md`](./bot-ua-source-notices.md).

## 1. Subprocessor & External Integration Inventory (F8)

### 1.1 Core Infrastructure Subprocessor

| Subprocessor | Services Used | Purpose & Data Processed | Data Location / Transfer |
| --- | --- | --- | --- |
| **Cloudflare, Inc.** | Workers, D1, KV, R2, Analytics Engine, Durable Objects, Queues | Edge click routing, conversion/postback attribution, campaign & flow configuration storage, aggregated analytics, uniqueness tracking, report exports, and encrypted D1 backups | Global edge execution; D1/R2/KV storage governed by the operator's Cloudflare account and Cloudflare DPA |

### 1.2 Optional Operator-Configured Integrations (Disabled by Default)

No third-party outbound data transfer occurs for the integrations below unless the operator explicitly enables and configures credentials or webhooks:

| Category | Examples | Direction & Data Transferred | Security / Privacy Control |
| --- | --- | --- | --- |
| **Ad Platform Connectors** | Meta, Google Ads, TikTok, MGID, PropellerAds, Taboola | Outbound S2S conversion signals (CAPI / Events API) and inbound campaign cost pulls | Credentials encrypted at rest via `CONNECTOR_VAULT_KEY`; OAuth token exchanges sent in POST bodies (never URL query strings) |
| **Alerting Webhooks** | Feishu / Lark, custom operational webhooks | Outbound operational alerts (cost anomalies, health checks, rule triggers) — no raw end-user PII | Operator-configured destination URL; opt-in per alarm rule |
| **IP Intelligence Feeds** | Sources listed in Section 3 (`shared/ip-db-sources.ts`) | **Inbound-only** scheduled HTTP `GET` fetches of public ASN/CIDR/IP lists; **no click or visitor PII is sent outbound** | `autoUpdate` defaults to `false`; strict HTTPS + `allowedHosts` whitelist; raw files stored without hot-path parsing |

## 2. Data-Flow, Privacy Controls & Retention Governance (F8)

### 2.1 High-Level Data Flow

1. **Inbound Click (`GET` redirect / LP visit)**: Worker evaluates campaign/flow rules, applies operator-configured privacy settings (`ipMode`, `consentMode`, `honorGpc`), derives a salted/hashed `visitorKey` (64-char hex SHA-256) where applicable, emits append-only metrics to Analytics Engine, and persists bounded attribution context to D1 (`conversion_click_context` / `conversion_context_jobs`).
2. **Inbound Postback (`GET`/`POST` S2S)**: Authenticated via postback key plus optional `POSTBACK_ALLOWED_CIDRS` IP allowlist and `POSTBACK_HMAC_SECRET` HMAC-SHA256 verification (`src/lib/postback-security.ts`), then joined with click context into `conversions`.
3. **Admin & Reporting API**: Protected by administrator session/token authentication (`requireAdmin`), RBAC role checks, and audit logging (`admin_logs`, `settings-audit.ts`).

### 2.2 Data Subject Rights (DSAR — `src/routes/privacy.ts`)

- **Access Control**: Strictly restricted to `administrator` role (verified both by global middleware and `requireAdministrator` inside the route).
- **Identifier Resolution**: Supports lookup by `clickId` (including 26-char Crockford Base32 outbound `sub_id` decoded to UUID) or 64-char hex SHA-256 `visitorKey`.
- **Portability Export**: Automatically redacts sensitive keys (`/secret|token|password|api_?key|postback_key|signature|pepper|jwt/i`) with `[REDACTED]` before returning payloads.
- **Erasure / Anonymization**: Defaults to `dryRun: true`; mutating execution requires explicit confirmation and operates only on mutable D1 tables (`conversion_click_context`, `conversion_context_jobs`, and anonymization of redundant dimension columns in `conversions`). Immutable audit tables (`landing_publication_guard_snapshots`, `runtime_*_versions`) are never altered.
- **Analytics Engine Limitation**: Cloudflare Analytics Engine is append-only and cannot delete individual historical rows; datapoints expire automatically according to platform retention.

### 2.3 Retention & Physical Purge Guardrails (`src/lib/retention.ts`, `src/lib/retention-purge.ts`)

- **Safe Default**: `RETENTION_PURGE_MODE` defaults to `off`; `POST` purge requests return `403` while read-only retention audits remain available.
- **Scheduled Cron**: Daily cron runs read-only `auditRetentionDryRun` only and never performs automatic physical deletion even if `RETENTION_PURGE_MODE=apply`.
- **Multi-Gate Physical Purge**: Executing `mode: "apply"` requires all four conditions simultaneously at the library layer:
  1. `RETENTION_PURGE_MODE=apply` in environment configuration,
  2. Authenticated `administrator` role,
  3. Non-empty `approvalRef` (written operator authorization reference),
  4. Exact `confirm === "PURGE"`.
- **Bounded & Audited Execution**: Deletes only allowlisted tables/date columns in bounded batches (`LIMIT` subqueries) and records every run in `retention_runs` and `admin_logs`.

### 2.4 Operator DPA & Compliance Checklist

- [ ] Execute Cloudflare's Data Processing Addendum (DPA) in the Cloudflare Dashboard for the production account.
- [ ] Review and enable only the IP intelligence feeds and ad-platform connectors required for your jurisdiction and business model.
- [ ] Configure `ipMode`, `consentMode`, and `honorGpc` per campaign/global privacy policy before serving EEA/UK/California traffic.
- [ ] Document an internal `approvalRef` workflow before ever enabling `RETENTION_PURGE_MODE=apply`.
- [ ] Re-audit Section 3 whenever `shared/ip-db-sources.ts` is modified in a pull request.

## 3. IP Intelligence Database License & Attribution Notice (F7)

The authoritative catalog is defined in [`shared/ip-db-sources.ts`](../shared/ip-db-sources.ts) (`IP_DB_SOURCES`, 18 sources; 10 core sources enabled by default when `autoUpdate` is turned on, 8 optional sources disabled by default; default scheduled refresh `03:37 UTC`).

| Source ID | Display Name | Kind | License | Attribution | Default Enabled | Default Cadence | Max Size | Upstream URL |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `iplogs-datacenter-asns` | IPLogs datacenter ASNs | `asn` | `CC BY 4.0` | `iplogs.com` | Yes | `daily` | 1 MB | `https://iplogs.com/data/datacenter-asns.csv` |
| `iplogs-vpn-asns` | IPLogs VPN ASNs | `asn` | `CC BY 4.0` | `iplogs.com` | Yes | `weekly` | 1 MB | `https://iplogs.com/data/vpn-asns.csv` |
| `iplogs-resi-backbones` | IPLogs residential-proxy backbones | `asn` | `CC BY 4.0` | `iplogs.com` | Yes | `weekly` | 1 MB | `https://iplogs.com/data/residential-proxy-backbones.csv` |
| `iplogs-tor-exits` | IPLogs Tor exits | `ip` | `Tor Project / IPLogs` | `The Tor Project` | Yes | `daily` | 1 MB | `https://iplogs.com/data/tor-exits.csv` |
| `iplogs-tor-relays` | IPLogs Tor relays (all, non-exit) | `context` | `Tor Project / IPLogs` | `The Tor Project` | No | `daily` | 2 MB | `https://iplogs.com/data/tor-relays.csv` |
| `iplogs-mullvad-relays` | IPLogs Mullvad relays (active) | `ip` | `Mullvad / IPLogs` | `Mullvad VPN` | Yes | `daily` | 256 KB | `https://iplogs.com/data/mullvad-relays.csv` |
| `iplogs-vpn-providers` | IPLogs VPN provider catalog | `context` | `CC BY 4.0` | `iplogs.com` | No | `weekly` | 1 MB | `https://iplogs.com/data/vpn-providers.json` |
| `iplogs-firehol-abusers` | FireHOL Level 1 | `ip` | `FireHOL` | `FireHOL` | No | `daily` | 2 MB | `https://iplogs.com/data/firehol-abusers.txt` |
| `iplogs-spamhaus-drop` | Spamhaus DROP | `ip` | `Spamhaus` | `Spamhaus` | No | `daily` | 2 MB | `https://iplogs.com/data/spamhaus-drop.txt` |
| `aws-ip-ranges` | AWS IP ranges | `ip` | `AWS` | `Amazon Web Services` | Yes | `daily` | 5 MB | `https://ip-ranges.amazonaws.com/ip-ranges.json` |
| `gcp-cloud-ranges` | GCP cloud ranges | `ip` | `Google` | `Google Cloud` | Yes | `weekly` | 2 MB | `https://www.gstatic.com/ipranges/cloud.json` |
| `cloudflare-ips-v4` | Cloudflare IPv4 | `ip` | `Cloudflare` | `Cloudflare` | Yes | `weekly` | 128 KB | `https://www.cloudflare.com/ips-v4` |
| `cloudflare-ips-v6` | Cloudflare IPv6 | `ip` | `Cloudflare` | `Cloudflare` | Yes | `weekly` | 128 KB | `https://www.cloudflare.com/ips-v6` |
| `digitalocean-ranges` | DigitalOcean ranges | `ip` | `DigitalOcean` | `DigitalOcean` | Yes | `weekly` | 1 MB | `https://digitalocean.com/geo/google.csv` |
| `oracle-cloud-ranges` | Oracle Cloud ranges | `ip` | `Oracle` | `Oracle Cloud` | No | `weekly` | 2 MB | `https://docs.oracle.com/iaas/tools/public_ip_ranges.json` |
| `fastly-ranges` | Fastly ranges | `ip` | `Fastly` | `Fastly` | No | `weekly` | 128 KB | `https://api.fastly.com/public-ip-list` |
| `iplogs-countries` | IPLogs country context | `context` | `CC BY 4.0` | `iplogs.com` | No | `monthly` | 1 MB | `https://iplogs.com/data/countries.csv` |
| `mobile-carrier-asns` | IPverse mobile carrier ASNs | `asn` | `CC0-1.0` | `ipverse/asn-info` | Yes | `monthly` | 8 MB | `https://raw.githubusercontent.com/ipverse/asn-info/master/as.csv` |

### 3.1 Attribution & License Notes

- **CC BY 4.0 (`iplogs.com`)**: Retain attribution to `iplogs.com` in the Geo & IP DBs UI (`attribution` field in `shared/ip-db-sources.ts`) and in this notice file when redistributing or deploying derived classifications.
- **CC0-1.0 (`ipverse/asn-info`)**: Dedicated to the public domain under Creative Commons Zero 1.0 Universal; attribution is retained for provenance clarity.
- **Upstream Public Feeds (Tor Project, Mullvad VPN, FireHOL, Spamhaus, AWS, Google Cloud, Cloudflare, DigitalOcean, Oracle Cloud, Fastly)**: Fetched on operator schedule as public operational IP/ASN lists. Operators enabling optional threat-intelligence feeds (`iplogs-firehol-abusers`, `iplogs-spamhaus-drop`) must verify compliance with upstream commercial-use terms (e.g., Spamhaus DROP usage policy) prior to enabling them in production.
