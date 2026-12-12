# Changelog

All notable changes to ArchPilot are documented in this file.

## [1.4.0]
- **Over-Engineering & Bloat Check (`Optimize > Check Over-Engineering & Bloat`, `--bloat`, MCP `check_bloat`):** Deterministically detects stdlib-replaceable dependencies (npm and Python), pass-through wrapper/shim files, and single-implementation interfaces or abstract classes.
- **Agent Skills Pack & Installer (`Generate & Export > Install Agent Skills (SKILL.md)`, `--init-skills`, `.claude-plugin/`):** Bundles 8 progressive-disclosure SDLC workflow skills (`archpilot-sdlc`, `archpilot-requirements`, `archpilot-plan`, `archpilot-code`, `archpilot-review`, `archpilot-cleanup`, `archpilot-migrate`, `archpilot-audit`) plus plugin and marketplace manifests.

## [1.3.0]
- **Unified API & DB Breaking-Change Diff (`--api-diff`):** Extended contract diffing beyond OpenAPI to **GraphQL** (`.graphql`/`.gql`), **Protobuf/gRPC** (`.proto`), **Prisma** (`*.prisma`), and **SQL migrations** (`*.sql` destructive DDL detection).
- **Interactive Blast-Radius Mode in Living Architecture Graph:** Click any module node to highlight its transitive upstream/downstream blast radius, dim unrelated nodes, and filter by **Cycles Only**, **Violations Only**, or **External Systems**.
- **Health & AI Cost Trend Sparklines (`Audit > View Health & Cost Trends`, `--history`, `--record-history`):** Track `.archpilot-history.json` snapshots over time with inline SVG sparklines in the Inspector Webview.
- **Minimal AI Context Pack (`Copy Minimal AI Context Pack`, `--context-pack <file>`, MCP `get_context_pack`):** Bundles target source + direct dependency public signatures + downstream dependents + applicable `archpilot.json` guardrails with exact token savings.
- **Multi-Repo Executive Rollup (`ArchPilot: Workspace Executive Rollup`):** Single dashboard aggregating scores, monthly AI spend, potential savings, and recurring findings across all repositories in a multi-root workspace.
- **Env Var & Config Drift Checker (`Audit > Check Env Var & Config Drift`, `--env-drift`, MCP `check_env_drift`):** Compares env var usages across JS/TS, Python, Go, Java, and Rust against `.env.example` with 1-click sync.
- **"What Breaks If I Edit This?" Impact CodeLens:** Shows downstream dependents and matching tests right at the top of shared files (toggleable via `archpilot.enableImpactCodeLens`).

## [1.2.0]
- **MCP Server Parity (`archpilot mcp`):** Added 7 new MCP tools (`plan_migration`, `get_token_breakdown`, `find_orphans`, `find_unused_deps`, `check_openapi_diff`, `compare_baseline`, `audit_dependencies`) bringing total MCP coverage to 14 tools.
- **Sticky PR Comment in GitHub Action (`action.yml`):** Added `comment-pr: "true"` support to auto-post and update a single sticky Pull Request comment combining the PR & QA Handoff Brief, OpenAPI Breaking-Change Diff, and Architecture Baseline Regression Diff.
- **Multi-Ecosystem Dependency Auditing & Unused Deps:** Extended `findUnusedDependencies` to Python (`requirements.txt`, `pyproject.toml`), Go (`go.mod`), and Java (`pom.xml`, `build.gradle`), and extended `runDependencyAudit` with `pip-audit`, `govulncheck`, and `osv-scanner` parsers for Python, Go, and Java.
- **Inspector Webview UX Upgrades:** Added live row search, severity/tone filter pills, a 1-click **Copy Markdown** button on every report, and an in-panel **Report Tabs** bar to switch between recent reports without overwriting previous views.

## [1.1.0]
- Replaced QuickPick result lists with a dedicated, theme-aware **ArchPilot Inspector Webview** panel that opens side-by-side in the editor and stays open while you work.
- Upgraded **Dependency CVE Audit**, **Token Breakdown**, **Upgrade & Migration Plan**, **Git Diff & Blast Radius**, **Architecture Baseline Diff**, **Orphan / Dead Files**, **Unused Dependencies**, and **OpenAPI Breaking Changes** to render rich KPI cards, severity badges, live token bars, and per-row action buttons (`Open`, `Exclude`, `Advisory`, `Run npm audit fix`, `Send to AI Chat`).

## [1.0.0]
- Added **OpenAPI Breaking-Change Diff** (`Audit > Check OpenAPI Breaking Changes` and `--api-diff`) to compare modified OpenAPI/Swagger YAML & JSON specs against `git HEAD` / `main` and catch removed endpoints, removed HTTP methods, removed 2xx responses, removed schema properties, and newly added `required` fields before merge.
- First stable `1.0.0` release of ArchPilot.

## [0.9.0]
- Added **Top Token Consumers Breakdown** (`Optimize > Inspect Token Breakdown` and `--tokens`) showing heaviest folders and files by estimated token count and `$/read`, with 1-click `.aiignore` exclusion.
- Added **Unused Dependencies Finder** (`Optimize > Find Unused Dependencies` and `--unused-deps`) to flag `package.json` runtime dependencies never imported in source, with 1-click `npm uninstall` and AI Chat review.
- Added **Orphan / Dead File Finder** (`Optimize > Find Orphan / Dead Files` and `--orphans`) to detect unreachable source files wasting AI agent tokens, with 1-click `.aiignore` exclusion and AI Chat cleanup review.
- Added **Architecture Baseline Snapshot & Diff** (`Audit > Compare Architecture Baseline`, `--save-baseline`, and `--compare-baseline`) to catch newly introduced circular dependencies, boundary breaks, external-system drift, and security regressions after refactors or upgrades.
- Added `CHANGELOG.md` for the VS Code Marketplace Changelog tab.

## [0.8.0]
- Added **Upgrade & Migration Readiness Planner** (`Audit > Plan Upgrade / Migration...`, `--migrate`, `--migrate-md`) with built-in playbooks (`Webpack -> Vite`, `Spring Boot 3 -> 4`, `CommonJS -> ESM`, `React 18 -> 19`, `Pydantic v1 -> v2`), dependency-ordered migration waves, and custom `migrations` guardrails in `archpilot.json`.
- Promoted **Reduce AI Token Cost (Exclude Large Files)** to the top of both the ArchPilot sidebar and File Explorer (`ArchPilot >`) right-click menus.
- Fixed File Explorer `ArchPilot >` URI handling and on-demand single-folder auditing.
- Added repo-aware **Update AGENTS.md** (merge with AI Chat preserving custom rules, replace fresh, or open).
- Renamed sidebar view title to **Workspace** (`ARCHPILOT: WORKSPACE`).

## [0.7.0]
- Reorganized repository right-click menus into value-ranked **Audit**, **Optimize**, and **Generate & Export** submenus.
- Added single-repository **Rescan Repository** command and **File Explorer** `ArchPilot >` context menu with automated menu parity tests.

## [0.6.0]
- Added progressive sidebar loading spinner (`Scanning X/Y repositories...`) for large multi-root workspaces.
- Cleaned up grade/score formatting and documentation copy.

## [0.5.0]
- Added **Dependency CVE Auditor** (`--dep-audit`) with automatic fallback to `https://registry.npmjs.org` for corporate Artifactory/Nexus registries, plus 1-click `npm audit fix` and AI Chat remediation.
- Added **1-Click PR & QA Handoff Brief** (`--pr-brief`) and **Living Architecture Diagrams** (`--diagram`, `--arch-md`, SVG export).
