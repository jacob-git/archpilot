---
name: archpilot-migrate
description: Plan and execute dependency-ordered framework or runtime migrations one wave at a time using ArchPilot migration playbooks.
---

# ArchPilot Migrate

Use this workflow for major upgrades and migrations (such as `webpack-to-vite`, `spring-boot-3-to-4`, `cjs-to-esm`, `react-18-to-19`, `pydantic-v1-to-v2`, or custom `archpilot.json` migration rules).

## 1. Build the Wave Plan
- Call `plan_migration` (fallback: `npx archpilot . --migrate <playbook>` or `--migrate-md <playbook>`) to group blockers into dependency-ordered waves.
- Optionally save a pre-migration baseline via `compare_baseline` with `save: true` (fallback: `npx archpilot . --save-baseline`).

## 2. Execute One Wave at a Time
- Start with Wave 1 (leaf files with zero internal blockers depending on them).
- Apply clean, minimal edits for every blocker in the current wave without rewriting unrelated code.
- Before starting the next wave:
  1. Run the project build, typecheck, and relevant tests.
  2. Run `check_diff` (fallback: `npx archpilot . --diff`) to confirm no unintended blast radius or boundary violations.

## 3. Finalize
- Re-run `plan_migration` to confirm blockers are down to zero.
- Run `compare_baseline` (fallback: `npx archpilot . --compare-baseline`) to confirm zero architecture regressions.
