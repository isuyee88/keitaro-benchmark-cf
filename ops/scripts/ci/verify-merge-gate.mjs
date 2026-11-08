#!/usr/bin/env node
import { mergeGatePasses } from "../dev/preflight-evidence.mjs";
import { readReleaseEvidence } from "./release-evidence.mjs";
// PR CI exercises the same read-only API contract against its merged base commit.
const sha = process.env.RELEASE_SHA ?? process.env.GITHUB_SHA;
const { number, pr, local, trees } = readReleaseEvidence(process.env.GITHUB_REPOSITORY, sha);
if (!mergeGatePasses(pr, sha, local, trees))
  throw new Error(
    "Release blocked: local preflight, CI build/bundle, D1 drift and Preview E2E must pass, and the production source tree must match the verified PR head.",
  );
console.log("PASS merged PR #" + number + " local and cloud gates for " + sha);
