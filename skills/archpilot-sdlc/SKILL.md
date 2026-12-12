---
name: archpilot-sdlc
description: Run the end-to-end ArchPilot SDLC workflow (requirements, plan, minimal code, and pre-PR review) with deterministic gates between phases.
---

# ArchPilot SDLC

Use this workflow to take a task from initial request through implementation and PR readiness using ArchPilot's atomic skills. Keep skill flow strictly one-way (playbook -> skill -> tool).

## Phase 1: Requirements Review
- Follow `archpilot-requirements` to check scope, reuse opportunities, boundaries, and contract risks.
- Gate: Stop and ask the user if acceptance criteria, edge cases, or scope boundaries are ambiguous.

## Phase 2: Architecture-Aware Plan
- Follow `archpilot-plan` to inspect target context packs and predict blast radius (`check_diff` with planned files).
- Gate: Pause for user sign-off if blast radius is high or API/DB contracts will change.

## Phase 3: Minimal Implementation
- Follow `archpilot-code` to apply the smallest boundary-safe change using existing helpers and stdlib first.
- Gate: Run build, typecheck, tests, `check_boundaries`, and `check_bloat` (fallback: `npx archpilot . --bloat`).

## Phase 4: QA & PR Review
- Follow `archpilot-review` to cover `untestedImpactedFiles`, verify contract diffs and env drift, and produce the PR and QA handoff brief.

## Specialized Workflows
- Use `archpilot-migrate` for wave-by-wave upgrades, `archpilot-cleanup` for dead code or token reduction, and `archpilot-audit` for security or CI gate triage.
