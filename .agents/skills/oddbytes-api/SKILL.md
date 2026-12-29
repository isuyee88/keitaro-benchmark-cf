---
name: oddbytes-api
description: Use when pulling OddBytes daily cost/target reports, listing campaigns or keyword suggestions via SOAP v3 (ODDBYTES_API_KEY only), or resolving targetingDomainId hashes, excluding bad placements, and managing negative keywords via OddBytes REST API v1 instead of driving the slow ExtJS browser UI.
---

# OddBytes Dual-Protocol API Skill (SOAP v3 + REST v1)

Use `ops/scripts/oddbytes/oddbytes-cli.mjs` for both official OddBytes APIs:

1. **SOAP v3 (`https://api.oddbytes.com/?v3=*`) — requires ONLY `ODDBYTES_API_KEY`**:
   - Account status, campaign list, daily cost/click/impression/conversion reports (`getDailyTargetsStats`), keyword suggestions (`getSuggested`).
   - Used by Worker Cost Auto-Sync connector (`kind: "oddbytes"`).
2. **REST API v1 (`https://platform.oddbytes.com/api/v1/{accountId}/*`) — requires `ODDBYTES_API_AUTH=accountId:username:password`** (or legacy 3 vars `ODDBYTES_ACCOUNT_ID` + `ODDBYTES_API_USERNAME` + `ODDBYTES_API_PASSWORD`):
   - Publisher domain hash lookup (`DomainMapping`), placement exclusion (`placementTargeting`), account negative keywords (`negativeKeywords`), NLP topic suggestions (`KeywordsSuggest`).
   - Used by Worker Auto-Stop-Loss (`platform: "oddbytes"`).

## Commands

```bash
# --- SOAP v3 (ODDBYTES_API_KEY ONLY) ---
# 1. Check account status & username
node ops/scripts/oddbytes/oddbytes-cli.mjs status

# 2. List campaigns (add --stats true for spend/click totals)
node ops/scripts/oddbytes/oddbytes-cli.mjs campaigns --stats true

# 3. Pull daily cost/target stats (strictly serial, max 14 days)
node ops/scripts/oddbytes/oddbytes-cli.mjs report --from 2026-12-28 --to 2026-12-28

# 4. SOAP keyword suggestions (activity + openingBid)
node ops/scripts/oddbytes/oddbytes-cli.mjs soap-suggest --pattern "smart ring" --region US --type PUSH

# --- REST v1 (ODDBYTES_API_AUTH="30569:user:pass") ---
# 5. Verify REST v1 enabled accounts
node ops/scripts/oddbytes/oddbytes-cli.mjs accounts

# 6. Query NLP / activity / top1000 suggestions
node ops/scripts/oddbytes/oddbytes-cli.mjs suggest --type PUSH --mode nlp_keywords --query "robot vacuum"

# 7. Resolve hashed targetingDomainId (t2) <-> real domain names
node ops/scripts/oddbytes/oddbytes-cli.mjs map-domains --ids 79fe83c7e827c787eb1d62b2ca515404
node ops/scripts/oddbytes/oddbytes-cli.mjs map-domains --domains amazon.com,postfun.com

# 8. List or exclude publisher placements (blacklist bad Site IDs / domains)
node ops/scripts/oddbytes/oddbytes-cli.mjs placements list --level campaigns --id 1608079
node ops/scripts/oddbytes/oddbytes-cli.mjs placements exclude --level campaigns --id 1608079 --domains bad1.com,bad2.com

# 9. Manage account-level negative keywords
node ops/scripts/oddbytes/oddbytes-cli.mjs negatives list
node ops/scripts/oddbytes/oddbytes-cli.mjs negatives add --keywords ringconn,anycubic,reolink
```

## Safety Rules

1. **Serial reporting**: OddBytes SOAP Reports allows only 1 report request at a time per account — never call `report` concurrently.
2. **Append-only exclusions**: `placements exclude` defaults to `APPEND` mode (never pass `--override true` unless explicitly requested).
3. **Never print secrets**: Keep `ODDBYTES_API_KEY` and `ODDBYTES_API_AUTH` in process env, `.dev.vars`, or `wrangler secret`.
