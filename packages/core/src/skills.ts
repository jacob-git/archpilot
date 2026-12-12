import { access, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

export type AgentSkillTarget = 'agents' | 'claude' | 'cursor' | 'github';

export interface AgentSkillDefinition {
  id: string;
  name: string;
  description: string;
  content: string;
}

export interface InstallSkillsOptions {
  target?: AgentSkillTarget;
  overwrite?: boolean;
}

export interface InstallSkillsResult {
  target: AgentSkillTarget;
  targetDir: string;
  created: string[];
  skipped: string[];
  overwritten: string[];
}

const TARGET_DIRS: Record<AgentSkillTarget, string> = {
  agents: '.agents/skills',
  claude: '.claude/skills',
  cursor: '.cursor/skills',
  github: '.github/skills',
};

export function resolveSkillsDir(target: AgentSkillTarget = 'agents'): string {
  return TARGET_DIRS[target];
}

function defineSkill(id: string, description: string, body: string): AgentSkillDefinition {
  return {
    id,
    name: id,
    description,
    content: `---\nname: ${id}\ndescription: ${description}\n---\n\n${body.trim()}\n`,
  };
}

const SKILLS: AgentSkillDefinition[] = [
  defineSkill(
    'archpilot-code',
    'Write minimal, architecture-safe code using ArchPilot context packs, boundary rules, and a strict reuse-before-writing decision ladder.',
    `# ArchPilot Code

Use this workflow when implementing features, bug fixes, or refactors so changes stay small, match repository boundaries, and avoid unnecessary dependencies.

## 1. Orient Without Full-Repo Scanning
- Check \`ARCHMAP.md\` or call \`get_arch_map\` first to locate modules and entry points.
- When editing an existing file, call \`get_context_pack\` (fallback: \`npx archpilot . --context-pack <file>\`) to get only its direct dependencies, downstream dependents, and applicable \`archpilot.json\` rules.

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
- Run \`check_boundaries\`, \`check_diff\` (fallback: \`npx archpilot . --diff\`), and \`check_bloat\` (fallback: \`npx archpilot . --bloat\`) to confirm zero boundary violations, zero new circular imports, minimal wrappers, and test coverage for impacted files.
- Run the project's build, typecheck, and test commands before reporting completion.`
  ),
  defineSkill(
    'archpilot-review',
    'Review pending git changes for blast radius, contract breaking changes, env drift, over-engineering, and QA regression gaps.',
    `# ArchPilot Review

Use this workflow before opening a pull request or when reviewing local changes.

## 1. Gather Deterministic Signals
Prefer ArchPilot MCP tools when available; otherwise run the CLI equivalents:
1. \`check_diff\` (fallback: \`npx archpilot . --diff\`) for changed files, transitive blast radius, and untested impacted files.
2. \`check_openapi_diff\` (fallback: \`npx archpilot . --api-diff\`) for breaking changes across OpenAPI, GraphQL, Protobuf, Prisma, and SQL migrations.
3. \`check_env_drift\` (fallback: \`npx archpilot . --env-drift\`) for undocumented or stale environment variables.
4. \`generate_pr_brief\` (fallback: \`npx archpilot . --pr-brief\`) when drafting the PR or QA handoff summary.

## 2. Inspect Diff Quality
- Flag boundary violations, new circular dependencies, and hardcoded secrets or unsafe patterns.
- Check for over-engineering: single-caller pass-through wrappers, unused exports, or new packages that duplicate stdlib functionality.
- Highlight any \`untestedImpactedFiles\` from \`check_diff\` so missing regression tests are added before merge.

## 3. Report Clearly
- Lead with blocking errors (security, breaking contract changes, boundary violations).
- List recommended tests to run from the blast-radius report and any remaining gaps.`
  ),
  defineSkill(
    'archpilot-cleanup',
    'Reduce repository bloat and AI token waste by finding orphan files, unused dependencies, and heavy context sinks.',
    `# ArchPilot Cleanup

Use this workflow when cleaning up dead code, trimming dependencies, or lowering AI agent token usage.

## 1. Measure Waste Deterministically
Run these checks (MCP first, CLI fallback):
1. \`find_orphans\` (fallback: \`npx archpilot . --orphans\`) to list unreachable source files with zero inbound imports.
2. \`find_unused_deps\` (fallback: \`npx archpilot . --unused-deps\`) to list declared dependencies never imported in source.
3. \`check_bloat\` (fallback: \`npx archpilot . --bloat\`) to detect stdlib-replaceable packages, pass-through wrappers, and single-implementation abstractions.
4. \`get_token_breakdown\` (fallback: \`npx archpilot . --tokens\`) to identify the heaviest folders and files.

## 2. Verify Before Deleting
- Static import graphs can miss dynamic imports, CLI scripts, or framework reflection. Search for string references, config entries, and \`package.json\` scripts before deleting any orphan file or dependency.
- Keep valid entry points and test fixtures; delete only confirmed dead code or unused packages.
- For large generated assets, logs, or data fixtures that must stay in the repo, add them to \`.aiignore\` and \`.cursorignore\`.

## 3. Refresh Repo Map and Verify
- Run \`npx archpilot . --map\` (or \`get_arch_map\`) if module layout changed so \`ARCHMAP.md\` stays accurate.
- Run build, typecheck, and tests after cleanup to confirm nothing broke.`
  ),
  defineSkill(
    'archpilot-migrate',
    'Plan and execute dependency-ordered framework or runtime migrations one wave at a time using ArchPilot migration playbooks.',
    `# ArchPilot Migrate

Use this workflow for major upgrades and migrations (such as \`webpack-to-vite\`, \`spring-boot-3-to-4\`, \`cjs-to-esm\`, \`react-18-to-19\`, \`pydantic-v1-to-v2\`, or custom \`archpilot.json\` migration rules).

## 1. Build the Wave Plan
- Call \`plan_migration\` (fallback: \`npx archpilot . --migrate <playbook>\` or \`--migrate-md <playbook>\`) to group blockers into dependency-ordered waves.
- Optionally save a pre-migration baseline via \`compare_baseline\` with \`save: true\` (fallback: \`npx archpilot . --save-baseline\`).

## 2. Execute One Wave at a Time
- Start with Wave 1 (leaf files with zero internal blockers depending on them).
- Apply clean, minimal edits for every blocker in the current wave without rewriting unrelated code.
- Before starting the next wave:
  1. Run the project build, typecheck, and relevant tests.
  2. Run \`check_diff\` (fallback: \`npx archpilot . --diff\`) to confirm no unintended blast radius or boundary violations.

## 3. Finalize
- Re-run \`plan_migration\` to confirm blockers are down to zero.
- Run \`compare_baseline\` (fallback: \`npx archpilot . --compare-baseline\`) to confirm zero architecture regressions.`
  ),
  defineSkill(
    'archpilot-audit',
    'Run a full ArchPilot architecture, security, CVE, and baseline audit and prioritize fixes deterministically.',
    `# ArchPilot Audit

Use this workflow when onboarding onto a repository, running periodic health checks, or resolving failing CI architecture gates.

## 1. Collect Full Audit Data
1. Call \`audit_repo\` (fallback: \`npx archpilot . --json\` or \`npx archpilot .\`) for overall score, stack detection, token footprint, and findings.
2. Call \`audit_dependencies\` (fallback: \`npx archpilot . --dep-audit\`) to check dependency CVEs across detected ecosystems.
3. Call \`compare_baseline\` (fallback: \`npx archpilot . --compare-baseline\`) if \`.archpilot-baseline.json\` exists.

## 2. Triage by Impact
- Fix \`error\` severity findings first: exposed secrets, security vulnerabilities, boundary violations, circular imports, and stale instruction paths.
- Call \`get_fix_prompt\` if a structured checklist helps sequence remaining warnings.
- Avoid suppressing rules in \`archpilot.json\` unless a finding is a documented intentional exception.

## 3. Confirm Clean Gate
- Re-run \`audit_repo\` (or \`npx archpilot . --fail-under 80\`) plus tests and typechecks after applying fixes.`
  ),
  defineSkill(
    'archpilot-requirements',
    'Review a feature request, ticket, or PRD against the real repository for scope, reuse, boundaries, contracts, and missing details before planning.',
    `# ArchPilot Requirements

Use this workflow when evaluating a new feature request, ticket, or PRD before technical design or coding starts.

## 1. Ground in the Real Codebase
- Read \`ARCHMAP.md\` or call \`get_arch_map\` (fallback: \`npx archpilot . --map\`) to map existing modules and entry points.
- Call \`get_architecture_diagram\` (fallback: \`npx archpilot . --diagram\`) to see internal module edges and external systems (databases, queues, external APIs).
- Read \`archpilot.json\` (if present) to note module boundary constraints.

## 2. Check Scope and Reuse (YAGNI)
- Identify existing modules, helpers, endpoints, or installed packages that already cover part of the request.
- Flag speculative requirements, extra configuration knobs, or premature abstractions that can be cut or deferred.

## 3. Surface Architecture and Contract Risks
- Note whether the request touches protected boundaries, API/DB contracts (OpenAPI, GraphQL, Protobuf, Prisma, SQL), or new environment variables.
- Call out security, auth, error-handling, and NFR impacts early.

## 4. Output a Readiness Check
- Summarize confirmed scope, impacted areas, reuse candidates, and architecture constraints.
- List specific clarifying questions to resolve before moving to \`archpilot-plan\`.`
  ),
  defineSkill(
    'archpilot-plan',
    'Turn clarified requirements into a file-by-file implementation plan with predicted blast radius, boundary checks, and QA coverage before editing.',
    `# ArchPilot Plan

Use this workflow after requirements are clear to produce a minimal, architecture-safe plan before writing code.

## 1. Inspect Only the Relevant Slice
- Call \`get_context_pack\` (fallback: \`npx archpilot . --context-pack <file>\`) on each target file to inspect its direct dependency signatures, downstream dependents, and applicable \`archpilot.json\` rules.

## 2. Predict Blast Radius Before Editing
- Call \`check_diff\` passing your planned \`files: [...]\` list (CLI fallback: inspect \`ARCHMAP.md\` and \`get_context_pack\` dependents) to identify downstream impacted modules, \`impactedTestsToRun\`, and \`untestedImpactedFiles\`.
- Note any contract files (OpenAPI, GraphQL, Protobuf, Prisma, SQL) or \`.env.example\` keys that must change alongside code.

## 3. Apply the Minimalism Check
- Avoid adding new files when an existing module fits cleanly.
- Avoid pass-through wrappers, single-implementation interfaces, and dependencies whose functionality exists in the standard library or already-installed packages.

## 4. Output the Execution Plan
- List the ordered files to edit, expected test additions for \`untestedImpactedFiles\`, and exact build, test, and ArchPilot verification commands to run.`
  ),
  defineSkill(
    'archpilot-sdlc',
    'Run the end-to-end ArchPilot SDLC workflow (requirements, plan, minimal code, and pre-PR review) with deterministic gates between phases.',
    `# ArchPilot SDLC

Use this workflow to take a task from initial request through implementation and PR readiness using ArchPilot's atomic skills. Keep skill flow strictly one-way (playbook -> skill -> tool).

## Phase 1: Requirements Review
- Follow \`archpilot-requirements\` to check scope, reuse opportunities, boundaries, and contract risks.
- Gate: Stop and ask the user if acceptance criteria, edge cases, or scope boundaries are ambiguous.

## Phase 2: Architecture-Aware Plan
- Follow \`archpilot-plan\` to inspect target context packs and predict blast radius (\`check_diff\` with planned files).
- Gate: Pause for user sign-off if blast radius is high or API/DB contracts will change.

## Phase 3: Minimal Implementation
- Follow \`archpilot-code\` to apply the smallest boundary-safe change using existing helpers and stdlib first.
- Gate: Run build, typecheck, tests, \`check_boundaries\`, and \`check_bloat\` (fallback: \`npx archpilot . --bloat\`).

## Phase 4: QA & PR Review
- Follow \`archpilot-review\` to cover \`untestedImpactedFiles\`, verify contract diffs and env drift, and produce the PR and QA handoff brief.

## Specialized Workflows
- Use \`archpilot-migrate\` for wave-by-wave upgrades, \`archpilot-cleanup\` for dead code or token reduction, and \`archpilot-audit\` for security or CI gate triage.`
  ),
];

export function getArchPilotSkills(): AgentSkillDefinition[] {
  return SKILLS.map((s) => ({ ...s }));
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

export async function installArchPilotSkills(
  rootDir: string,
  options?: InstallSkillsOptions
): Promise<InstallSkillsResult> {
  const target: AgentSkillTarget = options?.target ?? 'agents';
  const overwrite = options?.overwrite ?? false;
  const resolvedRoot = path.resolve(rootDir);
  const targetDir = resolveSkillsDir(target);

  const created: string[] = [];
  const skipped: string[] = [];
  const overwritten: string[] = [];

  for (const skill of SKILLS) {
    const relPath = `${targetDir}/${skill.id}/SKILL.md`;
    const absPath = path.join(resolvedRoot, relPath);
    const alreadyExists = await fileExists(absPath);

    if (alreadyExists && !overwrite) {
      skipped.push(relPath);
      continue;
    }

    await mkdir(path.dirname(absPath), { recursive: true });
    await writeFile(absPath, skill.content, 'utf8');

    if (alreadyExists) {
      overwritten.push(relPath);
    } else {
      created.push(relPath);
    }
  }

  return {
    target,
    targetDir,
    created,
    skipped,
    overwritten,
  };
}
