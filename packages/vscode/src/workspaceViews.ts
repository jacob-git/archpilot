import * as vscode from 'vscode';
import * as path from 'node:path';
import { access, readFile, writeFile } from 'node:fs/promises';
import {
  analyzeEnvDrift,
  buildMinimalContextPack,
  buildWorkspaceRollup,
  generateFixPrompt,
  installArchPilotSkills,
  type AgentSkillTarget,
} from '@archpilot/core';
import type { FolderAudit } from './types.js';
import { openInspectorPanel } from './reportView.js';
import { openArchitectureGraph } from './graphView.js';
import { showAuditTrendsInspector } from './insights.js';

async function openRelFile(rootDir: string, relPath: string): Promise<void> {
  const full = path.join(rootDir, relPath);
  try {
    await access(full);
  } catch {
    return;
  }
  const doc = await vscode.workspace.openTextDocument(full);
  await vscode.window.showTextDocument(doc, vscode.ViewColumn.One);
}

async function sendToAiChat(prompt: string, label: string): Promise<void> {
  try {
    await vscode.commands.executeCommand('workbench.action.chat.open', { query: prompt });
  } catch {
    await vscode.env.clipboard.writeText(prompt);
    void vscode.window.showInformationMessage(`Copied ${label} to clipboard.`);
  }
}

export async function handleCopyContextPackCommand(uri?: vscode.Uri): Promise<void> {
  const targetUri = uri ?? vscode.window.activeTextEditor?.document.uri;
  if (!targetUri || targetUri.scheme !== 'file') {
    void vscode.window.showInformationMessage(
      'Open or right-click a source file to build a Minimal AI Context Pack.'
    );
    return;
  }
  const wsFolder = vscode.workspace.getWorkspaceFolder(targetUri);
  const rootDir = wsFolder ? wsFolder.uri.fsPath : path.dirname(targetUri.fsPath);
  await showMinimalContextPackInspector(rootDir, targetUri.fsPath);
}

export async function showMinimalContextPackInspector(
  rootDir: string,
  targetFilePath: string
): Promise<void> {
  const pack = await buildMinimalContextPack(rootDir, targetFilePath);

  openInspectorPanel(
    {
      viewId: `context-pack-${pack.rootDir}-${pack.targetFile}`,
      tabTitle: `Context Pack: ${path.basename(pack.targetFile)}`,
      heading: `Minimal AI Context Pack: ${pack.targetFile}`,
      subheading: `Focused dependency slice — saves ~${pack.tokensSaved.toLocaleString('en-US')} tokens (${pack.savingsPercent}%) vs full-repo scan`,
      metrics: [
        { label: 'Pack Size', value: `~${pack.totalPackTokens.toLocaleString('en-US')} tok`, tone: 'ok' },
        { label: 'Tokens Saved', value: `${pack.savingsPercent}%`, tone: 'ok' },
        { label: 'Direct Deps', value: String(pack.directDependencies.length), tone: 'info' },
        { label: 'Dependents', value: String(pack.directDependents.length), tone: pack.directDependents.length > 5 ? 'warn' : 'info' },
      ],
      headerActions: [
        { id: 'sendAiChat', label: 'Send to AI Chat', primary: true },
        { id: 'copyPack', label: 'Copy Context Pack' },
      ],
      emptyMessage: `Standalone file with no local imports or boundary rules (~${pack.totalPackTokens.toLocaleString('en-US')} tokens).`,
      sections: [
        {
          title: `Applicable Architecture Guardrails (${pack.applicableBoundaries.length})`,
          rows: pack.applicableBoundaries.map((b) => ({
            title: b.name,
            badge: { text: 'Boundary', tone: 'warn' },
            meta: `Deny: ${b.deny.join(', ')}`,
            detail: b.message,
          })),
        },
        {
          title: `Direct Dependency Contracts (${pack.directDependencies.length})`,
          subtitle: 'Exported signatures only (implementation stripped to save tokens)',
          rows: pack.directDependencies.map((d) => ({
            title: d.file,
            badge: { text: `~${d.estimatedTokens} tok`, tone: 'info' },
            detail:
              d.exportsPreview.length > 0
                ? d.exportsPreview.slice(0, 3).join(' · ')
                : 'No exported signatures extracted',
            actions: [{ id: 'open', label: 'Open', payload: d.file }],
          })),
        },
        {
          title: `Downstream Dependents (${pack.directDependents.length})`,
          subtitle: 'Files that import this target',
          rows: pack.directDependents.map((dep) => ({
            title: dep,
            badge: { text: 'Dependent', tone: 'warn' },
            actions: [{ id: 'open', label: 'Open', payload: dep }],
          })),
        },
      ],
    },
    async (actionId, payload) => {
      if (actionId === 'copyPack') {
        await vscode.env.clipboard.writeText(pack.markdown);
        void vscode.window.showInformationMessage(
          `Copied Minimal AI Context Pack (~${pack.totalPackTokens.toLocaleString('en-US')} tok, ${pack.savingsPercent}% saved).`
        );
      } else if (actionId === 'sendAiChat') {
        await sendToAiChat(
          `${pack.markdown}\n\nUsing ONLY the focused context above (and obeying any architecture guardrails), help me with:`,
          'Minimal AI Context Pack'
        );
      } else if (actionId === 'open' && payload) {
        await openRelFile(pack.rootDir, payload);
      }
    }
  );
}

export async function showWorkspaceRollupInspector(
  audits: FolderAudit[]
): Promise<void> {
  if (audits.length === 0) {
    void vscode.window.showInformationMessage('No repositories have been audited yet.');
    return;
  }

  const rollup = buildWorkspaceRollup(
    audits.map((a) => ({ name: a.name, report: a.report }))
  );
  const auditByRoot = new Map(audits.map((a) => [a.rootDir, a]));

  openInspectorPanel(
    {
      viewId: 'workspace-rollup',
      tabTitle: `Executive Rollup (${rollup.repoCount})`,
      heading: `Multi-Repo Executive Rollup`,
      subheading: `${rollup.repoCount} repositories · ${rollup.totalFilesScanned.toLocaleString('en-US')} total files scanned`,
      metrics: [
        {
          label: 'Average Score',
          value: `${rollup.averageScore}/100 (${rollup.overallGrade})`,
          tone: rollup.averageScore >= 85 ? 'ok' : rollup.averageScore >= 65 ? 'warn' : 'error',
        },
        {
          label: 'Monthly AI Spend',
          value: `$${rollup.totalMonthlyCostUsd.toFixed(2)}/mo`,
          tone: rollup.totalMonthlyCostUsd > 50 ? 'warn' : 'info',
        },
        {
          label: 'Potential Savings',
          value: `$${rollup.totalPotentialSavingsUsd.toFixed(2)}/mo`,
          tone: rollup.totalPotentialSavingsUsd > 0 ? 'ok' : 'info',
        },
        {
          label: 'Errors / Warnings',
          value: `${rollup.totalErrors} / ${rollup.totalWarnings}`,
          tone: rollup.totalErrors > 0 ? 'error' : rollup.totalWarnings > 0 ? 'warn' : 'ok',
        },
      ],
      sections: [
        {
          title: `Repositories (${rollup.repos.length})`,
          subtitle: 'Sorted by lowest score first',
          rows: rollup.repos.map((r) => ({
            title: r.name,
            badge: {
              text: `${r.score}/100 (${r.grade})`,
              tone: r.score >= 85 ? 'ok' : r.score >= 65 ? 'warn' : 'error',
            },
            meta: `$${r.monthlyCostUsd.toFixed(2)}/mo · ${r.errors} err · ${r.warnings} warn`,
            detail: `${r.filesScanned} files · ~${r.alwaysOnTokens.toLocaleString('en-US')} always-on tok${r.potentialSavingsUsd > 0 ? ` · Save ~$${r.potentialSavingsUsd.toFixed(2)}/mo` : ''}`,
            actions: [
              { id: 'graph', label: 'Graph', payload: r.rootDir },
              { id: 'trends', label: 'Trends', payload: r.rootDir },
              { id: 'fixPrompt', label: 'Copy Fix Prompt', payload: r.rootDir },
            ],
          })),
        },
        {
          title: `Top Recurring Findings Across Repos (${rollup.topRecurringFindings.length})`,
          rows: rollup.topRecurringFindings.map((f) => ({
            title: f.id,
            badge: {
              text: f.severity,
              tone: f.severity === 'error' ? 'error' : f.severity === 'warning' ? 'warn' : 'info',
            },
            meta: `${f.reposAffected} repo${f.reposAffected === 1 ? '' : 's'} · ${f.totalOccurrences} occurrence${f.totalOccurrences === 1 ? '' : 's'}`,
          })),
        },
      ],
    },
    async (actionId, payload) => {
      if (!payload) return;
      const target = auditByRoot.get(payload);
      if (!target) return;
      if (actionId === 'graph') {
        await openArchitectureGraph(
          target.rootDir,
          `${target.report.overallScore}/100 (${target.report.grade})`
        );
      } else if (actionId === 'trends') {
        await showAuditTrendsInspector(target);
      } else if (actionId === 'fixPrompt') {
        await vscode.env.clipboard.writeText(generateFixPrompt(target.report));
        void vscode.window.showInformationMessage(`Copied fix prompt for ${target.name}.`);
      }
    }
  );
}

async function openRelFileAtLine(rootDir: string, relPath: string, line?: number): Promise<void> {
  const full = path.join(rootDir, relPath);
  try {
    await access(full);
  } catch {
    return;
  }
  const doc = await vscode.workspace.openTextDocument(full);
  const editor = await vscode.window.showTextDocument(doc, vscode.ViewColumn.One);
  if (line && line > 0) {
    const pos = new vscode.Position(line - 1, 0);
    editor.selection = new vscode.Selection(pos, pos);
    editor.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenter);
  }
}

export async function showEnvDriftInspector(audit: FolderAudit): Promise<void> {
  const buildModel = async () => {
    const res = await analyzeEnvDrift(audit.rootDir);
    const targetExample = res.envExamplePath ?? '.env.example';
    return {
      res,
      targetExample,
      model: {
        viewId: `env-drift-${audit.rootDir}`,
        tabTitle: `Env Drift: ${audit.name}`,
        heading: `Env Var & Config Drift: ${audit.name}`,
        subheading: res.envExamplePath
          ? `Comparing source code against ${res.envExamplePath}`
          : 'No .env.example found — click "Sync to .env.example" to create one',
        metrics: [
          { label: 'Used in Code', value: String(res.usedVars.length), tone: 'info' as const },
          { label: 'Documented', value: String(res.documentedVars.length), tone: 'info' as const },
          {
            label: 'Undocumented',
            value: String(res.undocumented.length),
            tone: (res.undocumented.length > 0 ? 'warn' : 'ok') as 'warn' | 'ok',
          },
          {
            label: 'Stale in Example',
            value: String(res.unusedDocumented.length),
            tone: (res.unusedDocumented.length > 0 ? 'warn' : 'ok') as 'warn' | 'ok',
          },
        ],
        headerActions:
          res.undocumented.length > 0
            ? [
                {
                  id: 'syncExample',
                  label: `Add ${res.undocumented.length} Missing Var${res.undocumented.length === 1 ? '' : 's'} to ${targetExample}`,
                  primary: true,
                },
              ]
            : res.envExamplePath
              ? [{ id: 'openExample', label: `Open ${res.envExamplePath}` }]
              : [],
        emptyMessage: `All ${res.usedVars.length} environment variables in ${audit.name} are cleanly in sync.`,
        sections: [
          {
            title: `Undocumented Env Vars (${res.undocumented.length})`,
            subtitle: `Referenced in code but missing from ${targetExample}`,
            rows: res.undocumented.map((u) => {
              const first = u.files[0];
              return {
                title: u.name,
                badge: { text: 'Missing', tone: 'warn' as const },
                meta: first
                  ? `${first.file}:${first.line}${u.files.length > 1 ? ` (+${u.files.length - 1} more)` : ''}`
                  : undefined,
                actions: first
                  ? [{ id: 'openLoc', label: 'Open', payload: `${first.file}::${first.line}` }]
                  : [],
              };
            }),
          },
          {
            title: `Unused Keys in ${targetExample} (${res.unusedDocumented.length})`,
            subtitle: 'Documented in example file but never referenced in source',
            rows: res.unusedDocumented.map((name) => ({
              title: name,
              badge: { text: 'Stale', tone: 'info' as const },
              actions: res.envExamplePath
                ? [{ id: 'openExample', label: `Open ${res.envExamplePath}` }]
                : [],
            })),
          },
        ],
      },
    };
  };

  let state = await buildModel();
  openInspectorPanel(state.model, async (actionId, payload) => {
    if (actionId === 'syncExample' && state.res.undocumented.length > 0) {
      const fullPath = path.join(audit.rootDir, state.targetExample);
      let existing = '';
      try {
        existing = await readFile(fullPath, 'utf8');
      } catch {
        existing = '# Environment variables\n';
      }
      const sep = existing.endsWith('\n') || existing.length === 0 ? '' : '\n';
      const additions = state.res.undocumented.map((u) => `${u.name}=`).join('\n');
      await writeFile(fullPath, `${existing}${sep}\n# Added by ArchPilot\n${additions}\n`, 'utf8');
      void vscode.window.showInformationMessage(
        `Added ${state.res.undocumented.length} env var(s) to ${state.targetExample}.`
      );
      state = await buildModel();
      return state.model;
    }
    if (actionId === 'openExample' && state.res.envExamplePath) {
      await openRelFile(audit.rootDir, state.res.envExamplePath);
    } else if (actionId === 'openLoc' && payload) {
      const [file, lineStr] = payload.split('::');
      await openRelFileAtLine(audit.rootDir, file, Number(lineStr) || 0);
    }
  });
}

export async function installAgentSkillsPicker(audit: FolderAudit): Promise<void> {
  const picked = await vscode.window.showQuickPick<
    vscode.QuickPickItem & { target: AgentSkillTarget }
  >(
    [
      {
        label: '.agents/skills (Recommended)',
        description: 'Cross-agent standard skill directory',
        target: 'agents',
      },
      {
        label: '.claude/skills',
        description: 'Claude Code skill directory',
        target: 'claude',
      },
      {
        label: '.cursor/skills',
        description: 'Cursor skill directory',
        target: 'cursor',
      },
      {
        label: '.github/skills',
        description: 'GitHub Copilot skill directory',
        target: 'github',
      },
    ],
    {
      placeHolder: `Select where to install ArchPilot SKILL.md workflows in ${audit.name}`,
    }
  );
  if (!picked) return;

  const res = await installArchPilotSkills(audit.rootDir, { target: picked.target });
  const totalWritten = res.created.length + res.overwritten.length;

  if (totalWritten === 0 && res.skipped.length > 0) {
    const choice = await vscode.window.showInformationMessage(
      `All ${res.skipped.length} ArchPilot skills already exist in ${res.targetDir}.`,
      'Overwrite Existing'
    );
    if (choice === 'Overwrite Existing') {
      const updated = await installArchPilotSkills(audit.rootDir, {
        target: picked.target,
        overwrite: true,
      });
      void vscode.window.showInformationMessage(
        `Updated ${updated.overwritten.length} ArchPilot skills in ${updated.targetDir}.`
      );
    }
    return;
  }

  const choice = await vscode.window.showInformationMessage(
    `Installed ${totalWritten} ArchPilot skills in ${res.targetDir}.`,
    'Open archpilot-code'
  );
  if (choice === 'Open archpilot-code') {
    await openRelFile(audit.rootDir, `${res.targetDir}/archpilot-code/SKILL.md`);
  }
}
