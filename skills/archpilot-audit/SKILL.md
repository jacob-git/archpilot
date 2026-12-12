---
name: archpilot-audit
description: Run a full ArchPilot architecture, security, CVE, and baseline audit and prioritize fixes deterministically.
---

# ArchPilot Audit

Use this workflow when onboarding onto a repository, running periodic health checks, or resolving failing CI architecture gates.

## 1. Collect Full Audit Data
1. Call `audit_repo` (fallback: `npx archpilot . --json` or `npx archpilot .`) for overall score, stack detection, token footprint, and findings.
2. Call `audit_dependencies` (fallback: `npx archpilot . --dep-audit`) to check dependency CVEs across detected ecosystems.
3. Call `compare_baseline` (fallback: `npx archpilot . --compare-baseline`) if `.archpilot-baseline.json` exists.

## 2. Triage by Impact
- Fix `error` severity findings first: exposed secrets, security vulnerabilities, boundary violations, circular imports, and stale instruction paths.
- Call `get_fix_prompt` if a structured checklist helps sequence remaining warnings.
- Avoid suppressing rules in `archpilot.json` unless a finding is a documented intentional exception.

## 3. Confirm Clean Gate
- Re-run `audit_repo` (or `npx archpilot . --fail-under 80`) plus tests and typechecks after applying fixes.
