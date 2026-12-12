import * as vscode from 'vscode';
import * as path from 'node:path';
import { access, readFile, writeFile } from 'node:fs/promises';
import {
  analyzeCodeBloat,
  analyzeOpenApiBreakingChanges,
  analyzeTokenBreakdown,
  BASELINE_FILENAME,
  compareAgainstBaseline,
  findOrphanFiles,
  findUnusedDependencies,
  HISTORY_FILENAME,
  loadAuditHistory,
  recordAuditSnapshot,
  saveArchitectureBaseline,
} from '@archpilot/core';
import type { FolderAudit } from './types.js';
import {
  openInspectorPanel,
  type InspectorSection,
  type InspectorSparkline,
  type InspectorViewModel,
} from './reportView.js';

async function fileExists(p: string): Promise<boolean> {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

async function openRelFile(rootDir: string, relPath: string, line?: number): Promise<void> {
  const full = path.join(rootDir, relPath);
  if (!(await fileExists(full))) return;
  const doc = await vscode.workspace.openTextDocument(full);
  const editor = await vscode.window.showTextDocument(doc, vscode.ViewColumn.One);
  if (line && line > 0) {
    const pos = new vscode.Position(line - 1, 0);
    editor.selection = new vscode.Selection(pos, pos);
    editor.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenter);
  }
}

async function sendToAiChat(prompt: string, label: string): Promise<void> {
  try {
    await vscode.commands.executeCommand('workbench.action.chat.open', { query: prompt });
  } catch {
    await vscode.env.clipboard.writeText(prompt);
    void vscode.window.showInformationMessage(`Copied ${label} prompt to clipboard.`);
  }
}

async function appendToIgnoreFile(filePath: string, entries: string[]): Promise<number> {
  const existing = (await fileExists(filePath)) ? await readFile(filePath, 'utf8') : '';
  const existingLines = new Set(
    existing
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
  );
  const toAdd = entries.filter((e) => !existingLines.has(e));
  if (toAdd.length === 0) return 0;
  const prefix = existing.length > 0 && !existing.endsWith('\n') ? '\n' : '';
  await writeFile(filePath, `${existing}${prefix}${toAdd.join('\n')}\n`, 'utf8');
  return toAdd.length;
}

export async function showOrphanFilesPicker(
  audit: FolderAudit,
  onMutate?: () => Promise<void>
): Promise<void> {
  const buildModel = async (): Promise<{
    model: InspectorViewModel;
    res: Awaited<ReturnType<typeof findOrphanFiles>>;
  }> => {
    const res = await findOrphanFiles(audit.rootDir);
    const model: InspectorViewModel = {
      viewId: `orphans-${audit.rootDir}`,
      tabTitle: `Orphan Files: ${audit.name}`,
      heading: `Orphan / Dead Files: ${audit.name}`,
      subheading: 'Unreachable source files with 0 incoming imports',
      metrics: [
        { label: 'Orphan Files', value: String(res.orphans.length), tone: res.orphans.length > 0 ? 'warn' : 'ok' },
        { label: 'Wasted Tokens', value: `~${res.totalWastedTokens.toLocaleString('en-US')}`, tone: res.totalWastedTokens > 0 ? 'warn' : 'ok' },
        { label: 'Code Files Checked', value: String(res.totalCodeFiles) },
      ],
      headerActions:
        res.orphans.length > 0
          ? [
              { id: 'ignoreAll', label: 'Exclude All in .aiignore', primary: true },
              { id: 'aiChat', label: 'Clean Up with AI Chat' },
            ]
          : [],
      emptyMessage: `0 unreachable orphan source files found in ${audit.name}.`,
      sections: [
        {
          title: `Unreachable Source Files (${res.orphans.length})`,
          rows: res.orphans.slice(0, 40).map((o) => ({
            title: o.file,
            meta: `~${o.estimatedTokens.toLocaleString('en-US')} tokens`,
            actions: [
              { id: 'open', label: 'Open', payload: o.file },
              { id: 'ignoreOne', label: 'Exclude', payload: o.file },
            ],
          })),
        },
      ],
    };
    return { model, res };
  };

  let state = await buildModel();
  openInspectorPanel(state.model, async (actionId, payload) => {
    if (actionId === 'ignoreAll') {
      const entries = state.res.orphans.map((o) => o.file);
      const added = await appendToIgnoreFile(path.join(audit.rootDir, '.aiignore'), entries);
      await appendToIgnoreFile(path.join(audit.rootDir, '.cursorignore'), entries);
      void vscode.window.showInformationMessage(`Excluded ${added} orphan files in .aiignore & .cursorignore.`);
      if (onMutate) await onMutate();
      state = await buildModel();
      return state.model;
    }
    if (actionId === 'ignoreOne' && payload) {
      await appendToIgnoreFile(path.join(audit.rootDir, '.aiignore'), [payload]);
      await appendToIgnoreFile(path.join(audit.rootDir, '.cursorignore'), [payload]);
      if (onMutate) await onMutate();
      state = await buildModel();
      return state.model;
    }
    if (actionId === 'aiChat') {
      const prompt = [
        `ArchPilot found ${state.res.orphans.length} source files in **${audit.name}** with 0 incoming imports (~${state.res.totalWastedTokens.toLocaleString('en-US')} tokens).`,
        'Please verify whether each file is truly dead code and help me safely delete unused ones:',
        '',
        ...state.res.orphans.slice(0, 25).map((o) => `- \`${o.file}\` (~${o.estimatedTokens} tokens)`),
      ].join('\n');
      await sendToAiChat(prompt, 'orphan cleanup');
    } else if (actionId === 'open' && payload) {
      await openRelFile(audit.rootDir, payload);
    }
  });
}

export async function showBaselineComparisonPicker(audit: FolderAudit): Promise<void> {
  const buildModel = async (): Promise<{
    model: InspectorViewModel;
    diff: Awaited<ReturnType<typeof compareAgainstBaseline>>;
  }> => {
    const diff = await compareAgainstBaseline(audit.rootDir);
    if (!diff.hasBaseline) {
      return {
        diff,
        model: {
          viewId: `baseline-${audit.rootDir}`,
          tabTitle: `Baseline: ${audit.name}`,
          heading: `Architecture Baseline: ${audit.name}`,
          subheading: `No ${BASELINE_FILENAME} found yet`,
          metrics: [],
          headerActions: [{ id: 'saveBaseline', label: 'Save Baseline Snapshot', primary: true }],
          emptyMessage: `Save a baseline snapshot before a refactor or upgrade, then compare afterward to verify zero regressions.`,
          sections: [],
        },
      };
    }

    const scoreStr = `${diff.baselineScore} -> ${diff.currentScore} (${diff.scoreDelta >= 0 ? '+' : ''}${diff.scoreDelta})`;
    const tokenStr = `${diff.tokenDelta >= 0 ? '+' : ''}${diff.tokenDelta.toLocaleString('en-US')} tok`;
    const statusTone =
      diff.status === 'regressed' ? 'error' : diff.status === 'improved' ? 'ok' : 'info';

    const sections: InspectorSection[] = [
      {
        title: `New Regressions Since Baseline (${diff.newFindings.length})`,
        rows: diff.newFindings.slice(0, 30).map((f) => ({
          title: f.file ? `${f.file}${f.line ? `:${f.line}` : ''}` : f.id,
          badge: { text: f.id, tone: f.severity === 'error' ? 'error' : 'warn' },
          detail: f.message,
          actions: f.file ? [{ id: 'open', label: 'Open', payload: `${f.file}::${f.line ?? 0}` }] : [],
        })),
      },
      {
        title: 'External System Drift',
        rows: [
          ...diff.newExternalSystems.map((s) => ({
            title: s,
            badge: { text: 'Added', tone: 'info' as const },
          })),
          ...diff.removedExternalSystems.map((s) => ({
            title: s,
            badge: { text: 'Removed', tone: 'warn' as const },
          })),
        ],
      },
      {
        title: `Resolved Since Baseline (${diff.resolvedSignatures.length})`,
        rows: diff.resolvedSignatures.slice(0, 20).map((sig) => ({
          title: sig.split('::')[0],
          badge: { text: 'Resolved', tone: 'ok' as const },
          detail: sig.split('::').slice(1).filter(Boolean).join(' · '),
        })),
      },
    ];

    const headerActions = [{ id: 'saveBaseline', label: 'Update Baseline Snapshot', primary: diff.newFindings.length === 0 }];
    if (diff.newFindings.length > 0) {
      headerActions.unshift({ id: 'aiRegressions', label: 'Fix Regressions with AI Chat', primary: true });
    }

    return {
      diff,
      model: {
        viewId: `baseline-${audit.rootDir}`,
        tabTitle: `Baseline: ${audit.name}`,
        heading: `Architecture Baseline Diff: ${audit.name}`,
        subheading: `Saved ${diff.baselineCreatedAt ?? 'previously'}`,
        metrics: [
          { label: 'Status', value: diff.status.toUpperCase(), tone: statusTone },
          { label: 'Score', value: scoreStr, tone: diff.scoreDelta < 0 ? 'error' : 'ok' },
          { label: 'Regressions', value: String(diff.newFindings.length), tone: diff.newFindings.length > 0 ? 'error' : 'ok' },
          { label: 'Resolved', value: String(diff.resolvedSignatures.length), tone: 'ok' },
          { label: 'Token Delta', value: tokenStr },
        ],
        headerActions,
        emptyMessage: 'No drift detected since the saved architecture baseline.',
        sections,
      },
    };
  };

  let state = await buildModel();
  openInspectorPanel(state.model, async (actionId, payload) => {
    if (actionId === 'saveBaseline') {
      const { baseline } = await saveArchitectureBaseline(audit.rootDir);
      void vscode.window.showInformationMessage(
        `Saved ${BASELINE_FILENAME} (Score ${baseline.overallScore}/100, ${baseline.findingSignatures.length} findings).`
      );
      state = await buildModel();
      return state.model;
    }
    if (actionId === 'aiRegressions') {
      const prompt = [
        `Please fix these ${state.diff.newFindings.length} architecture/security regressions introduced in **${audit.name}** since the saved baseline:`,
        '',
        ...state.diff.newFindings
          .slice(0, 20)
          .map(
            (f) =>
              `- **[${f.id}]** ${f.file ? `\`${f.file}${f.line ? `:${f.line}` : ''}\`` : ''}: ${f.message}${f.suggestion ? ` Fix: ${f.suggestion}` : ''}`
          ),
      ].join('\n');
      await sendToAiChat(prompt, 'baseline regression');
    } else if (actionId === 'open' && payload) {
      const [rel, lineStr] = payload.split('::');
      await openRelFile(audit.rootDir, rel, lineStr ? Number(lineStr) : undefined);
    }
  });
}

export async function showTokenBreakdownPicker(
  audit: FolderAudit,
  onMutate?: () => Promise<void>
): Promise<void> {
  const cfg = vscode.workspace.getConfiguration('archpilot');
  const rate = cfg.get<number>('costPerMillionInputTokens', 3);

  const buildModel = async (): Promise<InspectorViewModel> => {
    const res = await analyzeTokenBreakdown(audit.rootDir, rate);
    return {
      viewId: `tokens-${audit.rootDir}`,
      tabTitle: `Token Breakdown: ${audit.name}`,
      heading: `AI Token Cost Breakdown: ${audit.name}`,
      subheading: `Estimated at $${rate}/1M input tokens (excludes .gitignore & .aiignore)`,
      metrics: [
        { label: 'Total Tokens', value: `~${res.totalTokens.toLocaleString('en-US')}`, tone: 'info' },
        { label: 'Full Read Cost', value: `~$${res.fullReadCostUsd.toFixed(3)}`, tone: res.fullReadCostUsd > 0.25 ? 'warn' : 'ok' },
        { label: 'Text Files', value: String(res.totalFiles) },
      ],
      sections: [
        {
          title: 'Top Folders by Token Usage',
          subtitle: 'Exclude heavy generated/fixture folders to cut AI context waste',
          rows: res.topFolders.map((f) => ({
            title: f.folder,
            meta: `~${f.estimatedTokens.toLocaleString('en-US')} tok (${f.percentOfRepo}%) · ~$${f.costPerReadUsd.toFixed(4)}/read · ${f.fileCount} files`,
            percent: f.percentOfRepo,
            actions:
              f.folder !== '(root)'
                ? [{ id: 'ignoreFolder', label: 'Exclude Folder', payload: f.folder }]
                : [],
          })),
        },
        {
          title: 'Top Heaviest Files',
          rows: res.topFiles.map((f) => ({
            title: f.file,
            meta: `~${f.estimatedTokens.toLocaleString('en-US')} tok · ~$${f.costPerReadUsd.toFixed(4)}/read`,
            actions: [
              { id: 'open', label: 'Open', payload: f.file },
              { id: 'ignoreFile', label: 'Exclude', payload: f.file },
            ],
          })),
        },
      ],
    };
  };

  openInspectorPanel(await buildModel(), async (actionId, payload) => {
    if (actionId === 'ignoreFolder' && payload) {
      const entry = `${payload}/`;
      await appendToIgnoreFile(path.join(audit.rootDir, '.aiignore'), [entry]);
      await appendToIgnoreFile(path.join(audit.rootDir, '.cursorignore'), [entry]);
      void vscode.window.showInformationMessage(`Excluded "${entry}" in .aiignore & .cursorignore.`);
      if (onMutate) await onMutate();
      return buildModel();
    }
    if (actionId === 'ignoreFile' && payload) {
      await appendToIgnoreFile(path.join(audit.rootDir, '.aiignore'), [payload]);
      await appendToIgnoreFile(path.join(audit.rootDir, '.cursorignore'), [payload]);
      void vscode.window.showInformationMessage(`Excluded "${payload}" in .aiignore & .cursorignore.`);
      if (onMutate) await onMutate();
      return buildModel();
    }
    if (actionId === 'open' && payload) {
      await openRelFile(audit.rootDir, payload);
    }
  });
}

export async function showUnusedDepsPicker(audit: FolderAudit): Promise<void> {
  const res = await findUnusedDependencies(audit.rootDir);
  const rootUnused = res.unused.filter((u) => u.packageJsonPath === 'package.json').map((u) => u.name);

  const headerActions = [];
  if (rootUnused.length > 0) {
    headerActions.push({
      id: 'uninstallRoot',
      label: `Run npm uninstall (${rootUnused.length})`,
      primary: true,
    });
  }
  if (res.unused.length > 0) {
    headerActions.push({ id: 'aiChat', label: 'Review with AI Chat', primary: rootUnused.length === 0 });
  }

  openInspectorPanel(
    {
      viewId: `unused-deps-${audit.rootDir}`,
      tabTitle: `Unused Deps: ${audit.name}`,
      heading: `Unused Runtime Dependencies: ${audit.name}`,
      subheading: 'Cross-checked against source imports, npm scripts, and build/CSS configs',
      metrics: [
        { label: 'Unused', value: String(res.unused.length), tone: res.unused.length > 0 ? 'warn' : 'ok' },
        { label: 'Total Runtime Deps', value: String(res.totalDependencies) },
      ],
      headerActions,
      emptyMessage:
        res.totalDependencies === 0
          ? `No package.json runtime dependencies found in ${audit.name}.`
          : `All ${res.totalDependencies} runtime dependencies in ${audit.name} are referenced.`,
      sections: [
        {
          title: `Unreferenced Packages (${res.unused.length})`,
          rows: res.unused.map((u) => ({
            title: u.name,
            badge: { text: u.version, tone: 'warn' },
            meta: u.packageJsonPath,
            actions: [{ id: 'openPkg', label: 'Open package.json', payload: u.packageJsonPath }],
          })),
        },
      ],
    },
    async (actionId, payload) => {
      if (actionId === 'uninstallRoot' && rootUnused.length > 0) {
        const term = vscode.window.createTerminal({
          name: `ArchPilot: npm uninstall (${audit.name})`,
          cwd: audit.rootDir,
        });
        term.show();
        term.sendText(`npm uninstall ${rootUnused.join(' ')}`);
      } else if (actionId === 'aiChat') {
        const prompt = [
          `ArchPilot detected ${res.unused.length} runtime dependencies in **${audit.name}** that are not directly imported in source files.`,
          'Please verify whether any are needed implicitly and safely remove the truly unused ones:',
          '',
          ...res.unused.map((u) => `- \`${u.name}\` (${u.version}) in \`${u.packageJsonPath}\``),
        ].join('\n');
        await sendToAiChat(prompt, 'unused dependencies');
      } else if (actionId === 'openPkg' && payload) {
        await openRelFile(audit.rootDir, payload);
      }
    }
  );
}

export async function showOpenApiDiffPicker(audit: FolderAudit): Promise<void> {
  const res = await analyzeOpenApiBreakingChanges(audit.rootDir);
  const kindParts: string[] = [];
  if (res.specsByKind?.openapi) kindParts.push(`${res.specsByKind.openapi} OpenAPI`);
  if (res.specsByKind?.graphql) kindParts.push(`${res.specsByKind.graphql} GraphQL`);
  if (res.specsByKind?.protobuf) kindParts.push(`${res.specsByKind.protobuf} Protobuf`);
  if (res.specsByKind?.database) kindParts.push(`${res.specsByKind.database} DB/SQL`);
  const kindSummary = kindParts.length > 0 ? ` (${kindParts.join(' · ')})` : '';

  const mdSummary = [
    `### API Contract Breaking Changes (${audit.name} vs \`${res.comparedAgainst}\`)`,
    '',
    ...res.breakingChanges.map(
      (bc) => `- **[${bc.severity.toUpperCase()} / ${bc.ruleId}]** \`${bc.file}\`: ${bc.message} (${bc.suggestion})`
    ),
  ].join('\n');

  openInspectorPanel(
    {
      viewId: `openapi-diff-${audit.rootDir}`,
      tabTitle: `API Diff: ${audit.name}`,
      heading: `API Contract Breaking-Change Diff: ${audit.name}`,
      subheading: `OpenAPI · GraphQL · Protobuf · Prisma/SQL — compared against git ${res.comparedAgainst}${kindSummary}`,
      metrics: [
        { label: 'Contracts Checked', value: String(res.specsChecked) },
        { label: 'Breaking Changes', value: String(res.breakingChanges.length), tone: res.breakingChanges.length > 0 ? 'error' : 'ok' },
        { label: 'Additive Ops', value: `+${res.addedEndpoints.length}`, tone: 'ok' },
      ],
      headerActions:
        res.breakingChanges.length > 0
          ? [
              { id: 'aiChat', label: 'Review with AI Chat', primary: true },
              { id: 'copySummary', label: 'Copy Markdown Summary' },
            ]
          : [],
      emptyMessage:
        res.specsChecked === 0
          ? `No OpenAPI, GraphQL (.graphql/.gql), Protobuf (.proto), Prisma (.prisma), or SQL (.sql) contracts found in ${audit.name}.`
          : `0 breaking changes detected across ${res.specsChecked} contract${res.specsChecked === 1 ? '' : 's'}${kindSummary}.`,
      sections: [
        {
          title: `Breaking Changes (${res.breakingChanges.length})`,
          rows: res.breakingChanges.map((bc) => ({
            title: bc.file,
            badge: { text: bc.ruleId, tone: bc.severity === 'error' ? 'error' : 'warn' },
            meta: bc.message,
            detail: bc.suggestion,
            actions: [{ id: 'open', label: 'Open Spec', payload: bc.file }],
          })),
        },
        {
          title: `Additive Endpoints & Operations (${res.addedEndpoints.length})`,
          rows: res.addedEndpoints.map((ep) => ({
            title: ep,
            badge: { text: 'Added', tone: 'ok' },
          })),
        },
      ],
    },
    async (actionId, payload) => {
      if (actionId === 'copySummary') {
        await vscode.env.clipboard.writeText(mdSummary);
        void vscode.window.showInformationMessage('Copied API contract breaking-change summary to clipboard.');
      } else if (actionId === 'aiChat') {
        await sendToAiChat(
          `Please help resolve or safely version these API contract breaking changes in **${audit.name}**:\n\n${mdSummary}`,
          'API contract review'
        );
      } else if (actionId === 'open' && payload) {
        await openRelFile(audit.rootDir, payload);
      }
    }
  );
}

export async function showAuditTrendsInspector(audit: FolderAudit): Promise<void> {
  const buildModel = async (recordNow: boolean): Promise<InspectorViewModel> => {
    const existing = await loadAuditHistory(audit.rootDir);
    const summary =
      recordNow || existing.entries.length === 0
        ? await recordAuditSnapshot(audit.rootDir, audit.report)
        : existing;

    const entries = summary.entries;
    const latest = summary.latest;
    const fmtDate = (iso: string) => iso.slice(0, 10);
    const labels = entries.map((e) => fmtDate(e.timestamp));

    const scorePts = entries.map((e) => e.score);
    const costPts = entries.map((e) => Number((e.monthlyCostUsd + e.sinkRiskUsd).toFixed(2)));
    const findingPts = entries.map((e) => e.errors + e.warnings);

    const scoreDeltaStr =
      entries.length > 1 ? `${summary.scoreDelta >= 0 ? '+' : ''}${summary.scoreDelta} pts` : 'Initial';
    const costDeltaStr =
      entries.length > 1
        ? `${summary.monthlyCostDeltaUsd >= 0 ? '+' : ''}$${summary.monthlyCostDeltaUsd.toFixed(2)}/mo`
        : 'Initial';
    const findDeltaStr =
      entries.length > 1 ? `${summary.findingsDelta >= 0 ? '+' : ''}${summary.findingsDelta}` : 'Initial';

    const charts: InspectorSparkline[] = [
      {
        label: 'Architecture Score',
        value: latest ? `${latest.score}/100` : '—',
        delta: scoreDeltaStr,
        tone: summary.scoreDelta < 0 ? 'error' : 'ok',
        points: scorePts,
        labels,
      },
      {
        label: 'AI Token Cost ($/mo/dev)',
        value: latest ? `$${(latest.monthlyCostUsd + latest.sinkRiskUsd).toFixed(2)}` : '—',
        delta: costDeltaStr,
        tone: summary.monthlyCostDeltaUsd > 0 ? 'warn' : 'ok',
        points: costPts,
        labels,
      },
      {
        label: 'Open Findings',
        value: latest ? String(latest.errors + latest.warnings) : '—',
        delta: findDeltaStr,
        tone: summary.findingsDelta > 0 ? 'error' : 'info',
        points: findingPts,
        labels,
      },
    ];

    return {
      viewId: `trends-${audit.rootDir}`,
      tabTitle: `Trends: ${audit.name}`,
      heading: `Architecture & AI Cost Trends: ${audit.name}`,
      subheading: `${entries.length} recorded snapshot${entries.length === 1 ? '' : 's'} in ${HISTORY_FILENAME}`,
      metrics: [
        {
          label: 'Current Score',
          value: latest ? `${latest.score}/100 (${latest.grade})` : '—',
          tone: latest && latest.score >= 85 ? 'ok' : latest && latest.score >= 65 ? 'warn' : 'error',
        },
        {
          label: 'Score Delta',
          value: scoreDeltaStr,
          tone: summary.scoreDelta > 0 ? 'ok' : summary.scoreDelta < 0 ? 'error' : 'info',
        },
        {
          label: 'Monthly AI Cost',
          value: latest ? `$${(latest.monthlyCostUsd + latest.sinkRiskUsd).toFixed(2)}/mo` : '—',
          tone: summary.monthlyCostDeltaUsd > 0 ? 'warn' : 'ok',
        },
        {
          label: 'Snapshots',
          value: String(entries.length),
          tone: 'info',
        },
      ],
      charts,
      headerActions: [
        { id: 'record', label: 'Record Snapshot Now', primary: true },
        { id: 'openHistory', label: `Open ${HISTORY_FILENAME}` },
      ],
      emptyMessage: `No snapshots recorded yet. Click "Record Snapshot Now" to start tracking trends.`,
      sections: [
        {
          title: `Snapshot History (${entries.length})`,
          subtitle: 'Newest first',
          rows: [...entries].reverse().map((e) => ({
            title: e.timestamp.replace('T', ' ').slice(0, 19) + ' UTC',
            badge: {
              text: `${e.score}/100 (${e.grade})`,
              tone: e.score >= 85 ? 'ok' : e.score >= 65 ? 'warn' : 'error',
            },
            meta: `$${(e.monthlyCostUsd + e.sinkRiskUsd).toFixed(2)}/mo · ~${e.alwaysOnTokens.toLocaleString('en-US')} always-on tok`,
            detail: `${e.errors} errors, ${e.warnings} warnings across ${e.filesScanned} files`,
          })),
        },
      ],
    };
  };

  openInspectorPanel(await buildModel(false), async (actionId) => {
    if (actionId === 'record') {
      return buildModel(true);
    }
    if (actionId === 'openHistory') {
      await openRelFile(audit.rootDir, HISTORY_FILENAME);
    }
  });
}

export async function showCodeBloatInspector(audit: FolderAudit): Promise<void> {
  const res = await analyzeCodeBloat(audit.rootDir);

  const model: InspectorViewModel = {
    viewId: `bloat-${audit.rootDir}`,
    tabTitle: `Bloat Check: ${audit.name}`,
    heading: `Over-Engineering & Bloat Check: ${audit.name}`,
    subheading: 'Stdlib-replaceable dependencies, pass-through wrappers, and single-implementation abstractions',
    metrics: [
      {
        label: 'Total Signals',
        value: String(res.totalFindings),
        tone: res.totalFindings > 0 ? 'warn' : 'ok',
      },
      {
        label: 'Stdlib-Replaceable Deps',
        value: String(res.stdlibReplaceableDeps.length),
        tone: res.stdlibReplaceableDeps.length > 0 ? 'warn' : 'ok',
      },
      {
        label: 'Pass-Through Wrappers',
        value: String(res.passThroughWrappers.length),
        tone: res.passThroughWrappers.length > 0 ? 'warn' : 'ok',
      },
      {
        label: 'Single-Impl Abstractions',
        value: String(res.singleImplAbstractions.length),
        tone: res.singleImplAbstractions.length > 0 ? 'warn' : 'ok',
      },
      {
        label: 'Removable Tokens',
        value: `~${res.estimatedRemovableTokens.toLocaleString('en-US')}`,
        tone: res.estimatedRemovableTokens > 0 ? 'info' : 'ok',
      },
    ],
    headerActions:
      res.totalFindings > 0
        ? [{ id: 'aiChat', label: 'Simplify with AI Chat', primary: true }]
        : [],
    emptyMessage: `0 over-engineering or bloat signals found in ${audit.name}.`,
    sections: [
      {
        title: `Stdlib-Replaceable Dependencies (${res.stdlibReplaceableDeps.length})`,
        rows: res.stdlibReplaceableDeps.map((d) => ({
          title: `${d.name}@${d.version}`,
          badge: { text: d.ecosystem, tone: 'warn' as const },
          meta: `${d.manifestPath} -> ${d.replacement}`,
          detail: d.reason,
          actions: [{ id: 'open', label: 'Open', payload: d.manifestPath }],
        })),
      },
      {
        title: `Pass-Through Wrappers / Shims (${res.passThroughWrappers.length})`,
        rows: res.passThroughWrappers.map((w) => ({
          title: w.file,
          badge: { text: w.kind, tone: 'warn' as const },
          meta: `${w.effectiveLines} effective lines · ~${w.estimatedTokens} tokens`,
          detail: w.reason,
          actions: [{ id: 'open', label: 'Open', payload: w.file }],
        })),
      },
      {
        title: `Single-Implementation Abstractions (${res.singleImplAbstractions.length})`,
        rows: res.singleImplAbstractions.map((a) => ({
          title: `${a.kind}: ${a.name}`,
          badge: { text: '1 impl', tone: 'info' as const },
          meta: `${a.declaredIn}:${a.declaredLine} -> ${a.implementedClass} (${a.implementedIn})`,
          detail: a.suggestion,
          actions: [{ id: 'openLoc', label: 'Open', payload: `${a.declaredIn}::${a.declaredLine}` }],
        })),
      },
    ],
  };

  openInspectorPanel(model, async (actionId, payload) => {
    if (actionId === 'open' && payload) {
      await openRelFile(audit.rootDir, payload);
    } else if (actionId === 'openLoc' && payload) {
      const [file, lineStr] = payload.split('::');
      await openRelFile(audit.rootDir, file, Number(lineStr) || 0);
    } else if (actionId === 'aiChat') {
      const lines: string[] = [
        `ArchPilot found ${res.totalFindings} over-engineering / bloat signals in **${audit.name}** (~${res.estimatedRemovableTokens.toLocaleString('en-US')} removable tokens).`,
        'Please verify each item and help simplify safely:',
        '',
      ];
      for (const d of res.stdlibReplaceableDeps.slice(0, 15)) {
        lines.push(`- Dep \`${d.name}\` (${d.manifestPath}) -> replace with ${d.replacement}`);
      }
      for (const w of res.passThroughWrappers.slice(0, 15)) {
        lines.push(`- Wrapper \`${w.file}\` (${w.kind}): ${w.reason}`);
      }
      for (const a of res.singleImplAbstractions.slice(0, 15)) {
        lines.push(`- ${a.kind} \`${a.name}\` (${a.declaredIn}:${a.declaredLine}): ${a.suggestion}`);
      }
      await sendToAiChat(lines.join('\n'), 'code bloat simplification');
    }
  });
}
