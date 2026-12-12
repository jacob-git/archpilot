---
name: archpilot-plan
description: Turn clarified requirements into a file-by-file implementation plan with predicted blast radius, boundary checks, and QA coverage before editing.
---

# ArchPilot Plan

Use this workflow after requirements are clear to produce a minimal, architecture-safe plan before writing code.

## 1. Inspect Only the Relevant Slice
- Call `get_context_pack` (fallback: `npx archpilot . --context-pack <file>`) on each target file to inspect its direct dependency signatures, downstream dependents, and applicable `archpilot.json` rules.

## 2. Predict Blast Radius Before Editing
- Call `check_diff` passing your planned `files: [...]` list (CLI fallback: inspect `ARCHMAP.md` and `get_context_pack` dependents) to identify downstream impacted modules, `impactedTestsToRun`, and `untestedImpactedFiles`.
- Note any contract files (OpenAPI, GraphQL, Protobuf, Prisma, SQL) or `.env.example` keys that must change alongside code.

## 3. Apply the Minimalism Check
- Avoid adding new files when an existing module fits cleanly.
- Avoid pass-through wrappers, single-implementation interfaces, and dependencies whose functionality exists in the standard library or already-installed packages.

## 4. Output the Execution Plan
- List the ordered files to edit, expected test additions for `untestedImpactedFiles`, and exact build, test, and ArchPilot verification commands to run.
