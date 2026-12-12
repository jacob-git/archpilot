---
name: archpilot-requirements
description: Review a feature request, ticket, or PRD against the real repository for scope, reuse, boundaries, contracts, and missing details before planning.
---

# ArchPilot Requirements

Use this workflow when evaluating a new feature request, ticket, or PRD before technical design or coding starts.

## 1. Ground in the Real Codebase
- Read `ARCHMAP.md` or call `get_arch_map` (fallback: `npx archpilot . --map`) to map existing modules and entry points.
- Call `get_architecture_diagram` (fallback: `npx archpilot . --diagram`) to see internal module edges and external systems (databases, queues, external APIs).
- Read `archpilot.json` (if present) to note module boundary constraints.

## 2. Check Scope and Reuse (YAGNI)
- Identify existing modules, helpers, endpoints, or installed packages that already cover part of the request.
- Flag speculative requirements, extra configuration knobs, or premature abstractions that can be cut or deferred.

## 3. Surface Architecture and Contract Risks
- Note whether the request touches protected boundaries, API/DB contracts (OpenAPI, GraphQL, Protobuf, Prisma, SQL), or new environment variables.
- Call out security, auth, error-handling, and NFR impacts early.

## 4. Output a Readiness Check
- Summarize confirmed scope, impacted areas, reuse candidates, and architecture constraints.
- List specific clarifying questions to resolve before moving to `archpilot-plan`.
