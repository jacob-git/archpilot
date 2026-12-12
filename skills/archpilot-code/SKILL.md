---
name: archpilot-code
description: Write minimal, architecture-safe code using ArchPilot context packs, boundary rules, and a strict reuse-before-writing decision ladder.
---

# ArchPilot Code

Use this workflow when implementing features, bug fixes, or refactors so changes stay small, match repository boundaries, and avoid unnecessary dependencies.

## 1. Orient Without Full-Repo Scanning
- Check `ARCHMAP.md` or call `get_arch_map` first to locate modules and entry points.
- When editing an existing file, call `get_context_pack` (fallback: `npx archpilot . --context-pack <file>`) to get only its direct dependencies, downstream dependents, and applicable `archpilot.json` rules.

## 2. Minimalist Decision Ladder
Before adding new code or packages, stop at the first step that solves the problem:
1. Does this need to exist at all? Skip speculative helpers, flags, and future-proofing.
2. Is a helper or pattern already in the codebase? Reuse it.
3. Does the language standard library or native platform/browser API handle it? Use stdlib first.
4. Does an already-installed dependency cover it? Use existing dependencies before adding new ones.
5. Can it be written cleanly inline without a new file or pass-through wrapper? Keep it local.
6. Otherwise, write the smallest clear implementation that fits existing module boundaries.

Never drop security checks, input validation at trust boundaries, error handling, tests, or accessibility for brevity.

## 3. Verify Before Finishing
- Run `check_boundaries`, `check_diff` (fallback: `npx archpilot . --diff`), and `check_bloat` (fallback: `npx archpilot . --bloat`) to confirm zero boundary violations, zero new circular imports, minimal wrappers, and test coverage for impacted files.
- Run the project's build, typecheck, and test commands before reporting completion.
