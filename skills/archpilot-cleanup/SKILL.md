---
name: archpilot-cleanup
description: Reduce repository bloat and AI token waste by finding orphan files, unused dependencies, and heavy context sinks.
---

# ArchPilot Cleanup

Use this workflow when cleaning up dead code, trimming dependencies, or lowering AI agent token usage.

## 1. Measure Waste Deterministically
Run these checks (MCP first, CLI fallback):
1. `find_orphans` (fallback: `npx archpilot . --orphans`) to list unreachable source files with zero inbound imports.
2. `find_unused_deps` (fallback: `npx archpilot . --unused-deps`) to list declared dependencies never imported in source.
3. `check_bloat` (fallback: `npx archpilot . --bloat`) to detect stdlib-replaceable packages, pass-through wrappers, and single-implementation abstractions.
4. `get_token_breakdown` (fallback: `npx archpilot . --tokens`) to identify the heaviest folders and files.

## 2. Verify Before Deleting
- Static import graphs can miss dynamic imports, CLI scripts, or framework reflection. Search for string references, config entries, and `package.json` scripts before deleting any orphan file or dependency.
- Keep valid entry points and test fixtures; delete only confirmed dead code or unused packages.
- For large generated assets, logs, or data fixtures that must stay in the repo, add them to `.aiignore` and `.cursorignore`.

## 3. Refresh Repo Map and Verify
- Run `npx archpilot . --map` (or `get_arch_map`) if module layout changed so `ARCHMAP.md` stays accurate.
- Run build, typecheck, and tests after cleanup to confirm nothing broke.
