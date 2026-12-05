## Summary

- **`.github/workflows/deploy.yml`**: never silently exit `success` when a deploy is skipped (superseded SHA or missing credentials) or when `/api/health` tag mismatches the target SHA — fail loudly so GitHub Actions & Webhook notifications explicitly surface non-deployed runs.
- **`ops/scripts/dev/webhook-receiver.mjs`**: tag completed `deploy` runs with `deployStatus: "DEPLOYED" | "NOT_DEPLOYED"`, `durationSec`, and `deployAlert` whenever a deploy run is skipped, failed, or completes without uploading.