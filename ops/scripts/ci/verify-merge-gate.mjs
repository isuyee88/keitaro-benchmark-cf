#!/usr/bin/env node
import { mergeGatePasses, localStatusPasses } from "../dev/preflight-evidence.mjs";
import { readReleaseEvidence } from "./release-evidence.mjs";
// Production verifies the merged release; PR CI separately verifies ancestry and exact-head local preflight.
const sha = process.env.RELEASE_SHA ?? process.env.GITHUB_SHA;
const { number, pr, local, trees } = readReleaseEvidence(process.env.GITHUB_REPOSITORY, sha);
if (!localStatusPasses(local, pr.headRefOid))
  throw new Error("Release blocked: exact-head local/preflight must have one unambiguous successful status.");
if (!/^[0-9a-f]{40}$/.test(trees.head ?? "") || trees.head !== trees.merge)
  throw new Error("Release blocked: production source tree differs from the verified PR head tree.");
if (!mergeGatePasses(pr, sha, local, trees))
  throw new Error(
    "Release blocked: local preflight, CI build/bundle, D1 drift and Preview E2E must pass, and the production source tree must match the verified PR head.",
  );
console.log("PASS merged PR #" + number + " local and cloud gates for " + sha);
