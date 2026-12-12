#!/usr/bin/env node
import { access, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  analyzeBlastRadius,
  analyzeCodeBloat,
  analyzeEnvDrift,
  analyzeMigration,
  analyzeOpenApiBreakingChanges,
  analyzeTokenBreakdown,
  auditRepository,
  buildArchitectureDiagram,
  buildMinimalContextPack,
  compareAgainstBaseline,
  findOrphanFiles,
  findUnusedDependencies,
  formatHtmlReport,
  formatMarkdown,
  formatSarif,
  generateAgentsMd,
  generateArchitectureMd,
  generateArchMap,
  generateMermaidDiagram,
  generateMigrationPlanMd,
  generatePrHandoffBrief,
  generateSmartArchPilotConfig,
  installArchPilotSkills,
  loadAuditHistory,
  recordAuditSnapshot,
  runDependencyAudit,
  saveArchitectureBaseline,
  type AgentSkillTarget,
  type AuditReport,
  type MigrationPlaybookId,
  type Severity,
} from '@archpilot/core';
import { runMcpServer } from './mcp.js';

const RESET = '\x1b[0m';
const BOLD = '\x1b[1m';
const DIM = '\x1b[2m';
const RED = '\x1b[31m';
const YELLOW = '\x1b[33m';
const GREEN = '\x1b[32m';
const CYAN = '\x1b[36m';

function colorForScore(score: number): string {
  if (score >= 85) return GREEN;
  if (score >= 65) return YELLOW;
  return RED;
}

function severityTag(sev: Severity): string {
  if (sev === 'error') return `${RED}ERROR${RESET}`;
  if (sev === 'warning') return `${YELLOW}WARN ${RESET}`;
  return `${CYAN}INFO ${RESET}`;
}

function renderBar(score: number): string {
  const filled = Math.round(score / 5);
  return `${colorForScore(score)}${'█'.repeat(filled)}${DIM}${'░'.repeat(20 - filled)}${RESET}`;
}

function printReport(report: AuditReport): void {
  const scoreColor = colorForScore(report.overallScore);
  console.log('');
  console.log(`${BOLD}ArchPilot Report${RESET}  ${DIM}${report.rootDir}${RESET}`);
  console.log(
    `Overall Score: ${scoreColor}${BOLD}${report.overallScore}/100 (Grade ${report.grade})${RESET}  ${DIM}(${report.summary.filesScanned} files in ${report.summary.durationMs}ms)${RESET}`
  );
  const stackTags = [
    ...report.detectedStack.languages,
    ...report.detectedStack.frameworks,
    ...report.detectedStack.capabilities,
  ];
  if (stackTags.length > 0) {
    console.log(`${DIM}Detected Stack: ${stackTags.join(' · ')}${RESET}`);
  }
  const tf = report.tokenFootprint;
  const c = tf.costEstimate;
  const savingsPart =
    c.potentialMonthlySavingsUsd > 0
      ? ` · ${GREEN}Save ~$${c.potentialMonthlySavingsUsd.toFixed(2)}/mo/dev${RESET}`
      : '';
  console.log(
    `${DIM}Token Cost (${c.modelLabel}): ~${tf.alwaysOnInstructionTokens.toLocaleString('en-US')} tok/turn (~$${c.alwaysOnMonthlyUsd.toFixed(2)}/mo) · ${tf.tokenSinks.length} sinks (~$${c.sinkMonthlyRiskUsd.toFixed(2)}/mo risk)${RESET}${savingsPart}`
  );
  console.log('');

  for (const cat of report.categories) {
    const label = cat.label.padEnd(28);
    console.log(`  ${label} ${renderBar(cat.score)} ${BOLD}${String(cat.score).padStart(3)}/100${RESET}`);
  }

  console.log('');
  if (report.findings.length === 0) {
    console.log(`${GREEN}${BOLD}No issues found. Your repo is ready for AI coding agents.${RESET}`);
    console.log('');
    return;
  }

  console.log(
    `${BOLD}Findings${RESET} (${RED}${report.summary.errors} errors${RESET}, ${YELLOW}${report.summary.warnings} warnings${RESET}, ${CYAN}${report.summary.infos} info${RESET}):`
  );
  for (const f of report.findings) {
    const loc = f.file ? ` ${DIM}${f.file}${f.line ? `:${f.line}` : ''}${RESET}` : '';
    console.log(`  ${severityTag(f.severity)} [${f.id}]${loc}`);
    console.log(`        ${f.message}`);
    if (f.suggestion) {
      console.log(`        ${DIM}Fix: ${f.suggestion}${RESET}`);
    }
  }
  console.log('');
}

async function fileExists(p: string): Promise<boolean> {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

async function runInit(targetDir: string): Promise<void> {
  const agentsPath = path.join(targetDir, 'AGENTS.md');
  const configPath = path.join(targetDir, 'archpilot.json');

  if (await fileExists(agentsPath)) {
    console.log(`${DIM}Skipped AGENTS.md (already exists)${RESET}`);
  } else {
    const content = await generateAgentsMd(targetDir);
    await writeFile(agentsPath, content, 'utf8');
    console.log(`${GREEN}Created AGENTS.md${RESET}`);
  }

  if (await fileExists(configPath)) {
    console.log(`${DIM}Skipped archpilot.json (already exists)${RESET}`);
  } else {
    const configContent = await generateSmartArchPilotConfig(targetDir);
    await writeFile(configPath, configContent, 'utf8');
    console.log(`${GREEN}Created archpilot.json (auto-detected boundaries)${RESET}`);
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args[0] === 'mcp') {
    await runMcpServer();
    return;
  }

  let targetDir = '.';
  let format: 'text' | 'json' | 'sarif' | 'markdown' | 'html' = 'text';
  let initMode = false;
  let initSkillsMode = false;
  let skillsTargetRaw: string | undefined;
  let forceOverwrite = false;
  let mapMode = false;
  let diagramMode = false;
  let archMdMode = false;
  let prBriefMode = false;
  let depAuditMode = false;
  let npmRegistry: string | undefined;
  let migratePlaybook: MigrationPlaybookId | undefined;
  let writeMigrateMd = false;
  let orphansMode = false;
  let tokensMode = false;
  let unusedDepsMode = false;
  let saveBaselineMode = false;
  let compareBaselineMode = false;
  let apiDiffMode = false;
  let historyMode = false;
  let recordHistoryMode = false;
  let contextPackFile: string | undefined;
  let envDriftMode = false;
  let bloatMode = false;
  let diffMode = false;
  let failUnder: number | undefined;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--json') {
      format = 'json';
    } else if (arg === '--format') {
      const next = args[++i];
      if (
        next === 'text' ||
        next === 'json' ||
        next === 'sarif' ||
        next === 'markdown' ||
        next === 'html'
      ) {
        format = next;
      }
    } else if (arg === '--init') {
      initMode = true;
    } else if (arg === '--init-skills') {
      initSkillsMode = true;
    } else if (arg === '--skills-target') {
      skillsTargetRaw = args[++i];
    } else if (arg === '--force') {
      forceOverwrite = true;
    } else if (arg === '--map') {
      mapMode = true;
    } else if (arg === '--diagram') {
      diagramMode = true;
    } else if (arg === '--arch-md') {
      archMdMode = true;
    } else if (arg === '--pr-brief') {
      prBriefMode = true;
    } else if (arg === '--dep-audit') {
      depAuditMode = true;
    } else if (arg === '--registry') {
      npmRegistry = args[++i];
    } else if (arg === '--migrate' || arg === '--migrate-md') {
      migratePlaybook = (args[++i] ?? 'webpack-to-vite') as MigrationPlaybookId;
      if (arg === '--migrate-md') writeMigrateMd = true;
    } else if (arg === '--orphans') {
      orphansMode = true;
    } else if (arg === '--tokens') {
      tokensMode = true;
    } else if (arg === '--unused-deps') {
      unusedDepsMode = true;
    } else if (arg === '--save-baseline') {
      saveBaselineMode = true;
    } else if (arg === '--compare-baseline') {
      compareBaselineMode = true;
    } else if (arg === '--api-diff') {
      apiDiffMode = true;
    } else if (arg === '--history') {
      historyMode = true;
    } else if (arg === '--record-history') {
      recordHistoryMode = true;
    } else if (arg === '--context-pack') {
      contextPackFile = args[++i];
    } else if (arg === '--env-drift') {
      envDriftMode = true;
    } else if (arg === '--bloat') {
      bloatMode = true;
    } else if (arg === '--diff') {
      diffMode = true;
    } else if (arg === '--fail-under') {
      const next = Number(args[++i]);
      if (!Number.isNaN(next)) failUnder = next;
    } else if (arg === '-h' || arg === '--help') {
      console.log(`
Usage: archpilot [path] [options]
       archpilot mcp

Commands:
  mcp                          Start ArchPilot as an MCP stdio server for AI agents

Options:
  --init                       Generate starter AGENTS.md and smart archpilot.json
  --init-skills                Install ArchPilot SKILL.md workflows (default: .agents/skills)
  --skills-target <target>     Skill directory target: agents | claude | cursor | github
  --force                      Overwrite existing files when installing skills
  --map                        Generate compact ARCHMAP.md repo index to save agent tokens
  --diagram                    Output living Mermaid architecture diagram (modules + external systems)
  --arch-md                    Generate ARCHITECTURE.md with living Mermaid diagram
  --pr-brief                   Generate ready-to-paste PR & QA Handoff Brief (Markdown)
  --dep-audit                  Audit dependency CVEs (auto-falls back to public npmjs.org)
  --registry <url>             Optional npm registry URL for --dep-audit
  --migrate <playbook>         Scan upgrade blockers (webpack-to-vite | spring-boot-3-to-4 | cjs-to-esm | react-18-to-19 | pydantic-v1-to-v2)
  --migrate-md <playbook>      Generate dependency-ordered MIGRATION_PLAN.md
  --orphans                    Find unreachable/dead source files wasting AI tokens
  --tokens                     Show top folders and files by estimated AI token cost
  --unused-deps                Find unused package.json dependencies never imported in source
  --bloat                      Detect stdlib-replaceable deps, pass-through wrappers, and single-impl abstractions
  --save-baseline              Save .archpilot-baseline.json snapshot before refactors/upgrades
  --compare-baseline           Compare current architecture against .archpilot-baseline.json
  --api-diff                   Check modified OpenAPI/Swagger specs for breaking changes vs HEAD/main
  --diff                       Analyze git changed files, blast radius, and QA test gaps
  --format <fmt>               Output format: text | json | sarif | markdown | html (default: text)
  --json                       Alias for --format json
  --fail-under <score>         Exit with code 1 if overall score is below <score>
  -h, --help                   Show help
`);
      return;
    } else if (!arg.startsWith('-')) {
      targetDir = arg;
    }
  }

  const resolved = path.resolve(targetDir);
  if (initMode) {
    await runInit(resolved);
    if (!initSkillsMode) return;
  }
  if (initSkillsMode) {
    const validTargets = new Set<AgentSkillTarget>(['agents', 'claude', 'cursor', 'github']);
    const target = (skillsTargetRaw ?? 'agents') as AgentSkillTarget;
    if (!validTargets.has(target)) {
      console.error(
        `Invalid --skills-target "${skillsTargetRaw}". Expected one of: agents, claude, cursor, github.`
      );
      process.exitCode = 1;
      return;
    }
    const res = await installArchPilotSkills(resolved, {
      target,
      overwrite: forceOverwrite,
    });
    for (const p of res.created) console.log(`${GREEN}Created ${p}${RESET}`);
    for (const p of res.overwritten) console.log(`${CYAN}Updated ${p}${RESET}`);
    for (const p of res.skipped) console.log(`${DIM}Skipped ${p} (already exists)${RESET}`);
    return;
  }
  if (mapMode) {
    const mapContent = await generateArchMap(resolved);
    const mapPath = path.join(resolved, 'ARCHMAP.md');
    await writeFile(mapPath, mapContent, 'utf8');
    console.log(`${GREEN}Generated ARCHMAP.md (~${Math.ceil(mapContent.length / 4)} tokens)${RESET}`);
    return;
  }
  if (diagramMode) {
    const diagramData = await buildArchitectureDiagram(resolved);
    console.log(generateMermaidDiagram(diagramData));
    return;
  }
  if (archMdMode) {
    const md = await generateArchitectureMd(resolved);
    await writeFile(path.join(resolved, 'ARCHITECTURE.md'), md, 'utf8');
    console.log(`${GREEN}Generated ARCHITECTURE.md with live Mermaid diagram${RESET}`);
    return;
  }
  if (prBriefMode) {
    console.log(await generatePrHandoffBrief(resolved));
    return;
  }
  if (depAuditMode) {
    const depReport = await runDependencyAudit(resolved, { npmRegistry });
    if (format === 'json') {
      console.log(JSON.stringify(depReport, null, 2));
    } else {
      console.log('');
      console.log(`${BOLD}ArchPilot Dependency CVE Audit${RESET}  ${DIM}${depReport.rootDir}${RESET}`);
      console.log(
        `Total CVEs: ${depReport.counts.total} (${RED}${depReport.counts.critical} critical${RESET}, ${RED}${depReport.counts.high} high${RESET}, ${YELLOW}${depReport.counts.moderate} moderate${RESET}, ${CYAN}${depReport.counts.low} low${RESET})`
      );
      for (const note of depReport.notes) console.log(`${DIM}${note}${RESET}`);
      for (const v of depReport.vulnerabilities) {
        const fix = v.fixAvailable
          ? v.isBreakingFix
            ? `breaking fix -> ${v.fixedVersion ?? 'major'}`
            : `safe fix -> ${v.fixedVersion ?? 'available'}`
          : 'no auto-fix';
        console.log(`  [${v.severity.toUpperCase()}] ${v.packageName} (${fix}): ${v.title}`);
      }
      console.log('');
    }
    if (depReport.counts.critical > 0 || depReport.counts.high > 0) {
      process.exitCode = 1;
    }
    return;
  }
  if (migratePlaybook) {
    const plan = await analyzeMigration(resolved, { playbookId: migratePlaybook });
    if (writeMigrateMd) {
      const target = path.join(resolved, 'MIGRATION_PLAN.md');
      await writeFile(target, generateMigrationPlanMd(plan), 'utf8');
      console.log(`Created ${target} (${plan.totalBlockers} blockers across ${plan.impactedFileCount} files).`);
      return;
    }
    if (format === 'json') {
      console.log(JSON.stringify(plan, null, 2));
    } else if (format === 'markdown') {
      console.log(generateMigrationPlanMd(plan));
    } else {
      console.log('');
      console.log(`${BOLD}ArchPilot Migration Readiness: ${plan.name}${RESET}  ${DIM}${plan.rootDir}${RESET}`);
      console.log(
        `Blockers: ${plan.totalBlockers === 0 ? GREEN : YELLOW}${BOLD}${plan.totalBlockers}${RESET} across ${plan.impactedFileCount} files (effort: ${plan.estimatedEffort.toUpperCase()})`
      );
      for (const wave of plan.waves) {
        console.log(`\n${BOLD}${wave.label}${RESET} ${DIM}(${wave.files.length} files)${RESET}`);
        for (const f of wave.files.slice(0, 15)) {
          console.log(`  • ${f.file} (${f.blockerCount} blockers, ${f.dependentCount} dependents)`);
        }
      }
      console.log('');
    }
    return;
  }
  if (orphansMode) {
    const res = await findOrphanFiles(resolved);
    if (format === 'json') {
      console.log(JSON.stringify(res, null, 2));
    } else {
      console.log('');
      console.log(`${BOLD}ArchPilot Orphan / Dead File Finder${RESET}  ${DIM}${res.rootDir}${RESET}`);
      console.log(
        `Orphans: ${res.orphans.length === 0 ? GREEN : YELLOW}${BOLD}${res.orphans.length}${RESET} (~${res.totalWastedTokens.toLocaleString('en-US')} wasted tokens across ${res.totalCodeFiles} code files)`
      );
      for (const o of res.orphans.slice(0, 30)) {
        console.log(`  • ${o.file} (~${o.estimatedTokens.toLocaleString('en-US')} tok)`);
      }
      console.log('');
    }
    return;
  }
  if (tokensMode) {
    const res = await analyzeTokenBreakdown(resolved);
    if (format === 'json') {
      console.log(JSON.stringify(res, null, 2));
    } else {
      console.log('');
      console.log(`${BOLD}ArchPilot Token Breakdown${RESET}  ${DIM}${res.rootDir}${RESET}`);
      console.log(
        `Total: ~${res.totalTokens.toLocaleString('en-US')} tokens across ${res.totalFiles} files (~$${res.fullReadCostUsd.toFixed(3)}/full read at $${res.inputPerMillionUsd}/1M)`
      );
      console.log(`\n${BOLD}Top Folders:${RESET}`);
      for (const f of res.topFolders) {
        console.log(`  • ${f.folder.padEnd(28)} ~${f.estimatedTokens.toLocaleString('en-US')} tok (${f.percentOfRepo}%)`);
      }
      console.log(`\n${BOLD}Top Files:${RESET}`);
      for (const f of res.topFiles.slice(0, 10)) {
        console.log(`  • ${f.file.padEnd(40)} ~${f.estimatedTokens.toLocaleString('en-US')} tok`);
      }
      console.log('');
    }
    return;
  }
  if (unusedDepsMode) {
    const res = await findUnusedDependencies(resolved);
    if (format === 'json') {
      console.log(JSON.stringify(res, null, 2));
    } else {
      console.log('');
      console.log(`${BOLD}ArchPilot Unused Dependencies${RESET}  ${DIM}${res.rootDir}${RESET}`);
      console.log(
        `Unused: ${res.unused.length === 0 ? GREEN : YELLOW}${BOLD}${res.unused.length}${RESET} of ${res.totalDependencies} runtime dependencies`
      );
      for (const u of res.unused) {
        console.log(`  • ${u.name}@${u.version} ${DIM}(${u.packageJsonPath})${RESET}`);
      }
      console.log('');
    }
    return;
  }
  if (saveBaselineMode) {
    const { baselinePath, baseline } = await saveArchitectureBaseline(resolved);
    console.log(
      `Saved ${baselinePath} (Score ${baseline.overallScore}/100, ${baseline.moduleCount} modules, ${baseline.findingSignatures.length} findings).`
    );
    return;
  }
  if (compareBaselineMode) {
    const diff = await compareAgainstBaseline(resolved);
    if (!diff.hasBaseline) {
      console.error(`No baseline found at ${diff.baselinePath}. Run \`archpilot . --save-baseline\` first.`);
      process.exitCode = 1;
      return;
    }
    if (format === 'json') {
      console.log(JSON.stringify(diff, null, 2));
    } else {
      const color = diff.status === 'regressed' ? RED : diff.status === 'improved' ? GREEN : CYAN;
      console.log('');
      console.log(`${BOLD}ArchPilot Baseline Comparison${RESET}  ${DIM}${resolved}${RESET}`);
      console.log(
        `Status: ${color}${BOLD}${diff.status.toUpperCase()}${RESET} · Score: ${diff.baselineScore} -> ${diff.currentScore} (${diff.scoreDelta >= 0 ? '+' : ''}${diff.scoreDelta}) · New regressions: ${diff.newFindings.length} · Resolved: ${diff.resolvedSignatures.length}`
      );
      for (const f of diff.newFindings.slice(0, 20)) {
        console.log(`  ${severityTag(f.severity)} [${f.id}] ${DIM}${f.file ?? ''}${RESET}: ${f.message}`);
      }
      console.log('');
    }
    if (diff.status === 'regressed') process.exitCode = 1;
    return;
  }
  if (apiDiffMode) {
    const res = await analyzeOpenApiBreakingChanges(resolved);
    if (format === 'json') {
      console.log(JSON.stringify(res, null, 2));
    } else {
      console.log('');
      console.log(`${BOLD}ArchPilot API & DB Breaking-Change Diff${RESET}  ${DIM}(OpenAPI · GraphQL · Protobuf · Prisma/SQL vs ${res.comparedAgainst}, ${res.specsChecked} contracts checked)${RESET}`);
      if (res.specsChecked === 0) {
        console.log('No OpenAPI, GraphQL (.graphql/.gql), Protobuf (.proto), Prisma (.prisma), or SQL (.sql) contracts found in this repository.');
      } else if (res.breakingChanges.length === 0) {
        console.log(`${GREEN}${BOLD}0 breaking changes detected.${RESET}${res.addedEndpoints.length > 0 ? ` (+${res.addedEndpoints.length} additive endpoints/ops)` : ''}`);
      } else {
        for (const bc of res.breakingChanges) {
          console.log(`  ${severityTag(bc.severity)} [${bc.ruleId}] ${DIM}${bc.file}${RESET}: ${bc.message}`);
        }
      }
      console.log('');
    }
    if (res.breakingChanges.some((b) => b.severity === 'error')) {
      process.exitCode = 1;
    }
    return;
  }
  if (historyMode || recordHistoryMode) {
    const summary = recordHistoryMode
      ? await recordAuditSnapshot(resolved)
      : await loadAuditHistory(resolved);
    if (format === 'json') {
      console.log(JSON.stringify(summary, null, 2));
    } else {
      console.log('');
      console.log(`${BOLD}ArchPilot Health & AI Cost Trends${RESET}  ${DIM}${summary.historyPath}${RESET}`);
      if (summary.entries.length === 0) {
        console.log('No snapshots recorded yet. Run `archpilot . --record-history` to record your first snapshot.');
      } else {
        const latest = summary.latest!;
        const sDelta = summary.entries.length > 1 ? ` (${summary.scoreDelta >= 0 ? '+' : ''}${summary.scoreDelta} pts)` : '';
        const cDelta = summary.entries.length > 1 ? ` (${summary.monthlyCostDeltaUsd >= 0 ? '+' : ''}$${summary.monthlyCostDeltaUsd.toFixed(2)}/mo)` : '';
        console.log(
          `Snapshots: ${BOLD}${summary.entries.length}${RESET} · Latest Score: ${colorForScore(latest.score)}${BOLD}${latest.score}/100 (${latest.grade})${RESET}${sDelta} · AI Cost: $${(latest.monthlyCostUsd + latest.sinkRiskUsd).toFixed(2)}/mo${cDelta}`
        );
        for (const e of summary.entries.slice(-10)) {
          console.log(
            `  • ${e.timestamp.slice(0, 19).replace('T', ' ')}  Score ${String(e.score).padStart(3)}/100 (${e.grade})  $${(e.monthlyCostUsd + e.sinkRiskUsd).toFixed(2)}/mo  (${e.errors} err, ${e.warnings} warn)`
          );
        }
      }
      console.log('');
    }
    return;
  }
  if (contextPackFile) {
    const pack = await buildMinimalContextPack(resolved, contextPackFile);
    if (format === 'json') {
      console.log(JSON.stringify(pack, null, 2));
    } else {
      console.log(pack.markdown);
    }
    return;
  }
  if (envDriftMode) {
    const res = await analyzeEnvDrift(resolved);
    if (format === 'json') {
      console.log(JSON.stringify(res, null, 2));
    } else {
      console.log('');
      console.log(`${BOLD}ArchPilot Env Var & Config Drift${RESET}  ${DIM}${res.rootDir}${RESET}`);
      console.log(
        `Manifest: ${res.envExamplePath ?? '(none found)'} · Used in code: ${res.usedVars.length} · Undocumented: ${res.undocumented.length === 0 ? GREEN : YELLOW}${BOLD}${res.undocumented.length}${RESET} · Unused in .env.example: ${res.unusedDocumented.length}`
      );
      if (res.undocumented.length > 0) {
        console.log(`\n${YELLOW}${BOLD}Undocumented Env Vars (missing from ${res.envExamplePath ?? '.env.example'}):${RESET}`);
        for (const u of res.undocumented) {
          const loc = u.files[0] ? `${u.files[0].file}:${u.files[0].line}` : '';
          console.log(`  • ${u.name} ${DIM}(${loc}${u.files.length > 1 ? ` +${u.files.length - 1} more` : ''})${RESET}`);
        }
      }
      if (res.unusedDocumented.length > 0) {
        console.log(`\n${DIM}Documented but unreferenced in code:${RESET}`);
        for (const name of res.unusedDocumented) {
          console.log(`  • ${name}`);
        }
      }
      console.log('');
    }
    return;
  }
  if (bloatMode) {
    const res = await analyzeCodeBloat(resolved);
    if (format === 'json') {
      console.log(JSON.stringify(res, null, 2));
    } else {
      console.log('');
      console.log(`${BOLD}ArchPilot Over-Engineering & Bloat Check${RESET}  ${DIM}${res.rootDir}${RESET}`);
      console.log(
        `Signals: ${res.totalFindings === 0 ? GREEN : YELLOW}${BOLD}${res.totalFindings}${RESET} (${res.stdlibReplaceableDeps.length} stdlib-replaceable deps · ${res.passThroughWrappers.length} pass-through wrappers · ${res.singleImplAbstractions.length} single-impl abstractions · ~${res.estimatedRemovableTokens.toLocaleString('en-US')} removable tokens)`
      );
      if (res.stdlibReplaceableDeps.length > 0) {
        console.log(`\n${BOLD}Stdlib-Replaceable Dependencies:${RESET}`);
        for (const d of res.stdlibReplaceableDeps) {
          console.log(`  • ${d.name}@${d.version} ${DIM}(${d.manifestPath})${RESET} -> ${CYAN}${d.replacement}${RESET}`);
          console.log(`    ${DIM}${d.reason}${RESET}`);
        }
      }
      if (res.passThroughWrappers.length > 0) {
        console.log(`\n${BOLD}Pass-Through Wrappers / Shims:${RESET}`);
        for (const w of res.passThroughWrappers) {
          console.log(`  • ${w.file} ${DIM}[${w.kind}, ~${w.estimatedTokens} tok]${RESET}`);
          console.log(`    ${DIM}${w.reason}${RESET}`);
        }
      }
      if (res.singleImplAbstractions.length > 0) {
        console.log(`\n${BOLD}Single-Implementation Abstractions:${RESET}`);
        for (const a of res.singleImplAbstractions) {
          console.log(`  • ${a.kind} ${a.name} ${DIM}(${a.declaredIn}:${a.declaredLine} -> ${a.implementedClass} in ${a.implementedIn})${RESET}`);
        }
      }
      console.log('');
    }
    return;
  }
  if (diffMode) {
    const br = await analyzeBlastRadius(resolved);
    if (format === 'json') {
      console.log(JSON.stringify(br, null, 2));
    } else {
      const riskColor = br.riskLevel === 'high' ? RED : br.riskLevel === 'medium' ? YELLOW : GREEN;
      console.log('');
      console.log(`${BOLD}ArchPilot Diff & Blast Radius${RESET}  ${DIM}${br.rootDir}${RESET}`);
      console.log(
        `Risk: ${riskColor}${BOLD}${br.riskLevel.toUpperCase()}${RESET} · ${br.changedFiles.length} changed · ${br.transitiveDependents.length} downstream impacted · ${br.impactedModules.length} modules`
      );
      if (br.changedFiles.length > 0) {
        console.log(`\n${BOLD}Changed Files:${RESET}`);
        for (const f of br.changedFiles.slice(0, 20)) console.log(`  • ${f}`);
      }
      if (br.transitiveDependents.length > 0) {
        console.log(`\n${BOLD}Downstream Impacted Files:${RESET}`);
        for (const f of br.transitiveDependents.slice(0, 20)) console.log(`  → ${f}`);
      }
      if (br.impactedTestsToRun.length > 0) {
        console.log(`\n${BOLD}Recommended Tests to Run:${RESET}`);
        for (const f of br.impactedTestsToRun.slice(0, 20)) console.log(`  ✔ ${f}`);
      }
      if (br.untestedImpactedFiles.length > 0) {
        console.log(`\n${YELLOW}${BOLD}Untested Impacted Files (QA Gap):${RESET}`);
        for (const f of br.untestedImpactedFiles.slice(0, 20)) console.log(`  ⚠ ${f}`);
      }
      if (br.diffFindings.length > 0) {
        console.log(`\n${BOLD}Findings in Changed Files:${RESET}`);
        for (const f of br.diffFindings) {
          console.log(`  ${severityTag(f.severity)} [${f.id}] ${DIM}${f.file ?? ''}${RESET}: ${f.message}`);
        }
      }
      console.log('');
    }
    if (br.diffFindings.some((f) => f.severity === 'error')) {
      process.exitCode = 1;
    }
    return;
  }

  const report = await auditRepository(resolved);
  if (format === 'json') {
    console.log(JSON.stringify(report, null, 2));
  } else if (format === 'sarif') {
    console.log(formatSarif(report));
  } else if (format === 'markdown') {
    console.log(formatMarkdown(report));
  } else if (format === 'html') {
    console.log(formatHtmlReport(report));
  } else {
    printReport(report);
  }

  if (report.summary.errors > 0) {
    process.exitCode = 1;
  } else if (failUnder !== undefined && report.overallScore < failUnder) {
    process.exitCode = 1;
  }
}

main().catch((err: unknown) => {
  console.error(err);
  process.exitCode = 1;
});
