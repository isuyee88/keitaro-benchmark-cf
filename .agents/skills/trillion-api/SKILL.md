---
name: trillion-api
description: Use when checking Trillion Direct account balance, listing campaigns with bid/rank/whitelist/blacklist intel, pulling sync or async cost/SubID reports, discovering SubID traffic opportunities, checking RON categories or brand directory, or blacklisting/whitelisting SubIDs via Trillion Direct official API.
---

# Trillion Direct API Skill

Use `ops/scripts/trillion/trillion-cli.mjs` to operate Trillion Direct via `https://www.trillion.com/api.html` (`Authorization: Bearer <TRILLION_API_KEY>`, `type=json`).

## Credentials (Never Hardcode or Print)

Requires **1** variable in process env or repo `.dev.vars`:
- `TRILLION_API_KEY`

For Worker cost auto-sync and placement stop-loss (`platform: "trillion"`), set `wrangler secret put TRILLION_API_KEY` (or store encrypted token in Source Cost Connector UI).

## Commands

```bash
# 1. Account balance
node ops/scripts/trillion/trillion-cli.mjs balance

# 2. List campaigns (includes My_Bid, Average_Bid, Highest_Bid, Whitelist_Subids, Blacklist_Subids)
node ops/scripts/trillion/trillion-cli.mjs campaigns
node ops/scripts/trillion/trillion-cli.mjs campaigns --status paused --keyword aliexpress

# 3. Reports (auto-polls async Report_id via mode=report_status when queued!)
node ops/scripts/trillion/trillion-cli.mjs report --groupby keyword --period "last 7 days"
node ops/scripts/trillion/trillion-cli.mjs report --groupby day_keyword --from 2026-12-22 --to 2026-12-29
node ops/scripts/trillion/trillion-cli.mjs report --groupby subId --from 2026-12-27 --to 2026-12-29

# 4. Traffic opportunities (existing account keywords only -> returns untapped SubIDs + Recommended_Bid)
node ops/scripts/trillion/trillion-cli.mjs opportunities --keyword aliexpress --geo US --traffic all

# 5. RON categories (30 categories) & Brand directory (~83k brands, ~38s / 6.25MB -> always pass --search!)
node ops/scripts/trillion/trillion-cli.mjs inventory
node ops/scripts/trillion/trillion-cli.mjs brands --search ringconn --limit 20

# 6. Blacklist / Un-blacklist SubIDs (numeric SubIDs only; auto-batched max 30/request serially)
node ops/scripts/trillion/trillion-cli.mjs blacklist add --keyword aliexpress --geo us --traffic all --subids 729789103,1735193503
node ops/scripts/trillion/trillion-cli.mjs blacklist add --ron .us.subp.desktop.windows.chrome --subids 729789103
node ops/scripts/trillion/trillion-cli.mjs blacklist remove --keyword aliexpress --geo us --traffic all --subids 729789103

# 7. Whitelist SubID with custom premium bid
node ops/scripts/trillion/trillion-cli.mjs whitelist add --keyword aliexpress --geo us --traffic all --subid 729789103 --bid 0.26
```

## Protocol & Safety Rules

1. **Always use `www.trillion.com`**: Dropping `www.` triggers a redirect that strips the `Authorization` header.
2. **Strictly serial**: Never run concurrent Trillion API requests; batch writes sequentially.
3. **SubID constraints**: `bl_subid` / `wl_subid` accept numeric SubIDs only (max 30 per call for `bl_subid`); only 1 SubID action per request; `wl_subid` requires `--bid` (`premium_bid`).
4. **Report nuances**: `groupby=subId` requires `--from` and `--to` (passing `--period` returns `code=432`).
5. **No `suggest` or `country_list` modes**: Live server only supports `keyword`, `ron`, and `folder` CRUD plus read endpoints above.
6. **Negative keywords overwrite**: When updating `negative` keywords directly via API, Trillion replaces the entire list—always read existing negatives from `campaigns` first before modifying.
