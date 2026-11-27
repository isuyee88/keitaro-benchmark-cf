# Branch Hygiene Implementation Plan

> **For agentic workers:** Read the approved spec and this plan. Use `superpowers:executing-plans` for the inventory and reviewed cleanup. Never delete a branch based only on its name or a stale tracking ref.

**Goal:** Remove local and remote branches proven merged and unused while preserving active, unmerged, dirty, or worktree-owned work.

**Architecture:** Extend the existing read-only `worktree-hygiene.mjs` report to include local/remote merged branches, worktree occupancy, open-PR state, and explicit delete eligibility. Review the generated inventory, then perform branch deletions as a separate auditable action; the report itself remains non-destructive.

**Tech Stack:** Git CLI, GitHub PR read APIs/CLI under repository policy, Node.js operational scripts, node:test.

**Spec:** `docs/superpowers/specs/2026-11-27-operations-quality-and-efficiency-design.md` §7

## Global Constraints

- A branch may be deleted only after confirming all of the following: its commits are contained in the latest `origin/main` or the hosting platform confirms its pull request is merged; no open pull request or dependent work still references it; no worktree currently uses the branch; it is not the current branch or a protected/default branch.
- If a merged branch remains checked out in a worktree, record its path and state; do not delete or reset that worktree automatically to satisfy branch cleanup.
- Preserve unmerged branches and all uncommitted work.
- Do not use destructive recursive removal or reset commands.

## File Map

- `ops/scripts/dev/worktree-hygiene.mjs`: existing read-only worktree/local merged-branch inventory.
- `ops/scripts/dev/worktree-hygiene.test.mjs`: classification/parser tests.
- `docs/parity-sweep-coverage-2026-11-24.md` and a dated branch-cleanup evidence record: snapshot and per-ref disposition.
- Git refs and hosting PR state: inspected and updated only after the report has been reviewed.

### Task 1: Capture a Fresh Read-Only Inventory

- [ ] Fetch remote refs without pruning first; record current HEAD, default branch SHA, and fetch timestamp.
- [ ] Capture `git branch -vv`, `git branch --merged origin/main`, `git branch -r --merged origin/main`, `git worktree list --porcelain`, and dirty state for every worktree.
- [ ] Read open PRs and their head branches; flag branches with open PRs, dependent branches, or unknown ownership.
- [ ] Produce a Markdown row for every local/remote branch with merge proof, PR state, worktree path, current/protected status, and candidate/keep reason.

### Task 2: Improve the Read-Only Hygiene Report

**Files:** Modify `ops/scripts/dev/worktree-hygiene.mjs` and `.test.mjs` only.

- [ ] Add parser/classifier tests for current branch, main, merged local branch, merged remote branch, open PR, worktree occupied, dirty worktree, detached worktree, and unmerged branch.
- [ ] Add remote branch inventory and emit an explicit reason for every KEEP/CANDIDATE verdict.
- [ ] Keep the report non-destructive; assert tests that no `git branch -d`, `git push --delete`, `git worktree remove`, or reset command is invoked by report mode.
- [ ] Add stable JSON output for the evidence record while retaining a concise human-readable summary.
- [ ] Run `node --test ops/scripts/dev/worktree-hygiene.test.mjs`.

### Task 3: Review and Execute Proven Candidate Cleanup

- [ ] Refresh the inventory immediately before cleanup and recompute each candidate against latest `origin/main` and current PR state.
- [ ] Delete local candidates with safe merged-branch deletion only; skip any branch that became current, unmerged, PR-associated, or worktree-owned.
- [ ] Delete remote candidates only when the open-PR/dependency check passes and the remote branch is confirmed merged; do not delete an unmerged feature branch merely because its local tracking ref is stale.
- [ ] Prune remote-tracking refs only after recording that the corresponding remote branch no longer exists.
- [ ] Re-run the inventory and record before/after branch counts, every deleted ref, every retained ref, and reasons.

### Task 4: Add Recurring Handoff Checks

- [ ] Document the read-only branch report command in the delivery runbook and module handoff checklist.
- [ ] Require a fresh branch inventory at each module close; keep candidate deletion separate from module code changes.
- [ ] Verify CI/preflight script lint and tests for any operational script change; run `npm run lint` only on a clean, correctly scoped checkout to avoid touching current user changes.
- [ ] Have an independent release/ops reviewer verify the branch evidence and confirm no referenced worktree or PR was lost.

## Handoff Rule

This cleanup plan can run at each module handoff, but module 1 implementation remains first in the product sequence. Do not use this plan to remove any existing worktree or branch until its owners and dirty state have been reviewed.
