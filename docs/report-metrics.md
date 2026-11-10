# Report metric contract

## Object metrics (#140)

The click side uses Analytics SQL's weighted COUNT()/SUM() over AE. Conversion counts and money use D1, in the same left-closed/right-open reporting window. No click records are written to D1 by this feature.

- **Conv. / CR:** all approved conversions; CR = approved conversions / clicks.
- **Sales:** approved rows whose conversion_type is sale, not the approved total.
- **Leads:** approved rows whose conversion_type is lead. Registration/deposit/custom remain in Conv. but are not relabelled as leads or sales.
- **Rejected:** rejected rows whose conversion_type is rejected or trash. They contribute no confirmed revenue/payout. Legacy rejected rows are included; legacy approved rows with conversion_type=approved remain in Conv. without inventing a sale classification.
- **Revenue / payout:** approved rows only. Profit = revenue - click cost. ROI (confirmed) = profit / cost; EPC (confirmed) = revenue / clicks; CPC = cost / clicks. Zero denominators yield zero per row; an undefined aggregate ratio is displayed as an em dash.
- Ratios in the object totals row are recomputed from sums, not added. Sources and Networks totals use the full matching object set across pages. More than 5,000 matching objects requires narrower filters and produces an explicit totals error.
- Conversion-only groups/buckets survive the merge. Create report paginates the merged union with a deterministic click-count/group-key ordering, so a conversion-only row is neither dropped nor repeated on each click page.

### Network attribution decision

Choose **D1 offer membership mapping**, not a new AE blob or a schema migration. /api/report/networks reads all AE offer groups plus D1 offer conversion groups, then maps each offer through offers.network_id to an existing network. This makes existing historical traffic reportable immediately without inventing snapshots absent from historical events.

This is explicitly **current-offer-membership** attribution, exposed in the response and UI. Moving an offer reassigns its historical totals after the normal report-cache TTL. Archived offers retain ownership and count in Offers. Offers is a current inventory count, not a time-window count. Unassigned offers or dangling network references have no valid network and do not contribute to a named network. No historical network-at-click claim is made.

Network totals include offers with conversions but no clicks in the window and networks with zero events. AE group reads use stable pagination instead of the old 200-row single-dimension limit. Queries over 20,000 click groups fail visibly and request a narrower window/filters rather than publishing incomplete money/count totals. Versioned cache namespaces prevent old metric payloads from being reused.

### Cost corrections and extensions

The base cost is the AE click-cost sum. Future #135 historical cost corrections must be applied once at the shared click/offer metric boundary before network grouping and derived ratios; this change does not claim a cost-backfill API exists. Confirmed names describe conversion approval, not an additional payout-settlement state.

Custom metric formulas already have their own #14 implementation and tests. The #140 comment explicitly permits a written exemption for expert-tier configurable conversion-type state machines and include/capacity rules; that extension is outside this fixed-type pipeline repair. This does not exempt any of #140's six core acceptance criteria.

## Verification layers

- Real SQLite integration executes the migrated schema and report SQL for sale/lead/rejected, approved money, windows, campaign constraints, conversion-only groups, network membership and pagination. Only the external AE transport is substituted.
- Browser route fixtures verify presentation, column selection and filtered totals; they are component regressions, not evidence of a real Cloudflare/D1 endpoint.
- Cloud Preview runs full Playwright and real endpoint read checks. Local integration and post-deployment verification may read, insert, and update the simulated production data under the user's standing authorization. Use the existing production bindings directly; record created object IDs and retain test data. Deletion, purge, and irreversible cleanup, including test teardown, require separate explicit approval. Reviewed PR/CI deployment gates remain in force.
