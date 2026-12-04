import type { AuditReport } from './types.js';

export interface WorkspaceRollupRepo {
  name: string;
  rootDir: string;
  score: number;
  grade: string;
  errors: number;
  warnings: number;
  infos: number;
  filesScanned: number;
  alwaysOnTokens: number;
  monthlyCostUsd: number;
  potentialSavingsUsd: number;
  sinkCount: number;
}

export interface RecurringFindingSummary {
  id: string;
  reposAffected: number;
  totalOccurrences: number;
  severity: 'error' | 'warning' | 'info';
}

export interface WorkspaceRollup {
  repoCount: number;
  averageScore: number;
  overallGrade: string;
  totalFilesScanned: number;
  totalErrors: number;
  totalWarnings: number;
  totalInfos: number;
  totalAlwaysOnMonthlyUsd: number;
  totalSinkRiskMonthlyUsd: number;
  totalMonthlyCostUsd: number;
  totalPotentialSavingsUsd: number;
  repos: WorkspaceRollupRepo[];
  topRecurringFindings: RecurringFindingSummary[];
}

function gradeForScore(score: number): string {
  if (score >= 90) return 'A';
  if (score >= 80) return 'B';
  if (score >= 70) return 'C';
  if (score >= 60) return 'D';
  return 'F';
}

export function buildWorkspaceRollup(
  inputs: Array<{ name: string; report: AuditReport }>
): WorkspaceRollup {
  const repos: WorkspaceRollupRepo[] = [];
  let scoreSum = 0;
  let totalFilesScanned = 0;
  let totalErrors = 0;
  let totalWarnings = 0;
  let totalInfos = 0;
  let totalAlwaysOnMonthlyUsd = 0;
  let totalSinkRiskMonthlyUsd = 0;
  let totalPotentialSavingsUsd = 0;

  const findingStats = new Map<
    string,
    { repos: Set<string>; occurrences: number; severity: 'error' | 'warning' | 'info' }
  >();

  for (const item of inputs) {
    const r = item.report;
    const cost = r.tokenFootprint.costEstimate;
    const repoMonthly = Number((cost.alwaysOnMonthlyUsd + cost.sinkMonthlyRiskUsd).toFixed(2));

    repos.push({
      name: item.name,
      rootDir: r.rootDir,
      score: r.overallScore,
      grade: r.grade,
      errors: r.summary.errors,
      warnings: r.summary.warnings,
      infos: r.summary.infos,
      filesScanned: r.summary.filesScanned,
      alwaysOnTokens: r.tokenFootprint.alwaysOnInstructionTokens,
      monthlyCostUsd: repoMonthly,
      potentialSavingsUsd: Number(cost.potentialMonthlySavingsUsd.toFixed(2)),
      sinkCount: r.tokenFootprint.tokenSinks.length,
    });

    scoreSum += r.overallScore;
    totalFilesScanned += r.summary.filesScanned;
    totalErrors += r.summary.errors;
    totalWarnings += r.summary.warnings;
    totalInfos += r.summary.infos;
    totalAlwaysOnMonthlyUsd += cost.alwaysOnMonthlyUsd;
    totalSinkRiskMonthlyUsd += cost.sinkMonthlyRiskUsd;
    totalPotentialSavingsUsd += cost.potentialMonthlySavingsUsd;

    for (const f of r.findings) {
      const existing = findingStats.get(f.id) ?? {
        repos: new Set<string>(),
        occurrences: 0,
        severity: f.severity,
      };
      existing.repos.add(item.name);
      existing.occurrences += 1;
      if (f.severity === 'error') existing.severity = 'error';
      else if (f.severity === 'warning' && existing.severity === 'info') existing.severity = 'warning';
      findingStats.set(f.id, existing);
    }
  }

  // Sort repos worst-first so engineering leads see top attention items first
  repos.sort(
    (a, b) => a.score - b.score || b.errors - a.errors || b.monthlyCostUsd - a.monthlyCostUsd
  );

  const topRecurringFindings: RecurringFindingSummary[] = [...findingStats.entries()]
    .map(([id, st]) => ({
      id,
      reposAffected: st.repos.size,
      totalOccurrences: st.occurrences,
      severity: st.severity,
    }))
    .sort((a, b) => b.reposAffected - a.reposAffected || b.totalOccurrences - a.totalOccurrences)
    .slice(0, 15);

  const averageScore = inputs.length > 0 ? Math.round(scoreSum / inputs.length) : 100;

  return {
    repoCount: inputs.length,
    averageScore,
    overallGrade: gradeForScore(averageScore),
    totalFilesScanned,
    totalErrors,
    totalWarnings,
    totalInfos,
    totalAlwaysOnMonthlyUsd: Number(totalAlwaysOnMonthlyUsd.toFixed(2)),
    totalSinkRiskMonthlyUsd: Number(totalSinkRiskMonthlyUsd.toFixed(2)),
    totalMonthlyCostUsd: Number((totalAlwaysOnMonthlyUsd + totalSinkRiskMonthlyUsd).toFixed(2)),
    totalPotentialSavingsUsd: Number(totalPotentialSavingsUsd.toFixed(2)),
    repos,
    topRecurringFindings,
  };
}
