---
name: archpilot-review
description: Review pending git changes for blast radius, contract breaking changes, env drift, over-engineering, and QA regression gaps.
---

# ArchPilot Review

Use this workflow before opening a pull request or when reviewing local changes.

## 1. Gather Deterministic Signals
Prefer ArchPilot MCP tools when available; otherwise run the CLI equivalents:
1. `check_diff` (fallback: `npx archpilot . --diff`) for changed files, transitive blast radius, and untested impacted files.
2. `check_openapi_diff` (fallback: `npx archpilot . --api-diff`) for breaking changes across OpenAPI, GraphQL, Protobuf, Prisma, and SQL migrations.
3. `check_env_drift` (fallback: `npx archpilot . --env-drift`) for undocumented or stale environment variables.
4. `generate_pr_brief` (fallback: `npx archpilot . --pr-brief`) when drafting the PR or QA handoff summary.

## 2. Inspect Diff Quality
- Flag boundary violations, new circular dependencies, and hardcoded secrets or unsafe patterns.
- Check for over-engineering: single-caller pass-through wrappers, unused exports, or new packages that duplicate stdlib functionality.
- Highlight any `untestedImpactedFiles` from `check_diff` so missing regression tests are added before merge.

## 3. Report Clearly
- Lead with blocking errors (security, breaking contract changes, boundary violations).
- List recommended tests to run from the blast-radius report and any remaining gaps.
