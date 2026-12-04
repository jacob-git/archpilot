import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { auditRepository } from './audit.js';
import type { AuditReport } from './types.js';

export const HISTORY_FILENAME = '.archpilot-history.json';
const MAX_HISTORY_ENTRIES = 60;

export interface AuditHistoryEntry {
  timestamp: string;
  score: number;
  grade: string;
  errors: number;
  warnings: number;
  alwaysOnTokens: number;
  monthlyCostUsd: number;
  sinkRiskUsd: number;
  filesScanned: number;
}

export interface AuditTrendSummary {
  historyPath: string;
  entries: AuditHistoryEntry[];
  latest?: AuditHistoryEntry;
  previous?: AuditHistoryEntry;
  scoreDelta: number;
  monthlyCostDeltaUsd: number;
  findingsDelta: number;
}

export function summarizeAuditHistory(
  rootDir: string,
  entries: AuditHistoryEntry[]
): AuditTrendSummary {
  const historyPath = path.join(path.resolve(rootDir), HISTORY_FILENAME);
  const latest = entries.length > 0 ? entries[entries.length - 1] : undefined;
  const previous = entries.length > 1 ? entries[entries.length - 2] : undefined;

  const scoreDelta = latest && previous ? latest.score - previous.score : 0;
  const monthlyCostDeltaUsd =
    latest && previous
      ? Number(((latest.monthlyCostUsd + latest.sinkRiskUsd) - (previous.monthlyCostUsd + previous.sinkRiskUsd)).toFixed(2))
      : 0;
  const findingsDelta =
    latest && previous
      ? (latest.errors + latest.warnings) - (previous.errors + previous.warnings)
      : 0;

  return {
    historyPath,
    entries,
    latest,
    previous,
    scoreDelta,
    monthlyCostDeltaUsd,
    findingsDelta,
  };
}

export async function loadAuditHistory(rootDir: string): Promise<AuditTrendSummary> {
  const resolved = path.resolve(rootDir);
  const historyPath = path.join(resolved, HISTORY_FILENAME);
  try {
    const raw = await readFile(historyPath, 'utf8');
    const parsed = JSON.parse(raw) as { entries?: AuditHistoryEntry[] } | AuditHistoryEntry[];
    const entries = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed.entries)
        ? parsed.entries
        : [];
    return summarizeAuditHistory(resolved, entries);
  } catch {
    return summarizeAuditHistory(resolved, []);
  }
}

export async function recordAuditSnapshot(
  rootDir: string,
  existingReport?: AuditReport
): Promise<AuditTrendSummary> {
  const resolved = path.resolve(rootDir);
  const report = existingReport ?? (await auditRepository(resolved));
  const current = await loadAuditHistory(resolved);

  const entry: AuditHistoryEntry = {
    timestamp: new Date().toISOString(),
    score: report.overallScore,
    grade: report.grade,
    errors: report.summary.errors,
    warnings: report.summary.warnings,
    alwaysOnTokens: report.tokenFootprint.alwaysOnInstructionTokens,
    monthlyCostUsd: Number(report.tokenFootprint.costEstimate.alwaysOnMonthlyUsd.toFixed(2)),
    sinkRiskUsd: Number(report.tokenFootprint.costEstimate.sinkMonthlyRiskUsd.toFixed(2)),
    filesScanned: report.summary.filesScanned,
  };

  const entries = [...current.entries];
  const last = entries[entries.length - 1];
  const isDuplicateRecent =
    last &&
    last.score === entry.score &&
    last.errors === entry.errors &&
    last.warnings === entry.warnings &&
    last.alwaysOnTokens === entry.alwaysOnTokens &&
    last.monthlyCostUsd === entry.monthlyCostUsd &&
    Date.now() - Date.parse(last.timestamp) < 5 * 60_000;

  if (isDuplicateRecent) {
    entries[entries.length - 1] = entry;
  } else {
    entries.push(entry);
  }

  const trimmed = entries.slice(-MAX_HISTORY_ENTRIES);
  const historyPath = path.join(resolved, HISTORY_FILENAME);
  await writeFile(historyPath, JSON.stringify({ version: 1, entries: trimmed }, null, 2) + '\n', 'utf8');

  return summarizeAuditHistory(resolved, trimmed);
}
