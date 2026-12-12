import * as vscode from 'vscode';
import * as path from 'node:path';
import { access, readFile, writeFile } from 'node:fs/promises';
import {
  auditRepository,
  DEFAULT_CONFIG,
  generateAgentsMd,
  generateArchitectureMd,
  generateArchMap,
  generateFixPrompt,
  generateGitignore,
  generateReadmeBadge,
  generateSmartArchPilotConfig,
  type Finding,
} from '@archpilot/core';
import { ArchPilotTreeProvider } from './treeProvider.js';
import { ArchPilotCodeActionProvider } from './codeActions.js';
import { openArchitectureGraph } from './graphView.js';
import {
  exportExecutiveHtmlReport,
  generateAndCopyPrBrief,
  generateOrUpdateAgentsMd,
  runDependencyAuditPicker,
  selectModelPresetPicker,
  showBlastRadiusPicker,
  showMigrationPlanner,
} from './reports.js';
import {
  showAuditTrendsInspector,
  showBaselineComparisonPicker,
  showCodeBloatInspector,
  showOpenApiDiffPicker,
  showOrphanFilesPicker,
  showTokenBreakdownPicker,
  showUnusedDepsPicker,
} from './insights.js';
import {
  handleCopyContextPackCommand,
  installAgentSkillsPicker,
  showEnvDriftInspector,
  showWorkspaceRollupInspector,
} from './workspaceViews.js';
import {
  ArchPilotImpactCodeLensProvider,
  showFileImpactInspector,
} from './impactCodeLens.js';
import {
  isTreeNode,
  isUriLike,
  pickWorkspaceFolder,
  rootDirFromNode,
  toVsCodeSeverity,
  type CommandTarget,
} from './workspaceHelpers.js';
import type { FolderAudit, TreeNode } from './types.js';

async function exists(p: string): Promise<boolean> {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

async function openFileInEditor(filePath: string): Promise<void> {
  const doc = await vscode.workspace.openTextDocument(filePath);
  await vscode.window.showTextDocument(doc);
}

async function addIgnoreToConfig(rootDir: string, relPath: string): Promise<void> {
  const configPath = path.join(rootDir, 'archpilot.json');
  let configObj: Record<string, unknown>;
  if (await exists(configPath)) {
    try {
      configObj = JSON.parse(await readFile(configPath, 'utf8')) as Record<string, unknown>;
    } catch {
      void vscode.window.showErrorMessage('archpilot.json contains invalid JSON.');
      return;
    }
  } else {
    configObj = {
      maxFileLines: DEFAULT_CONFIG.maxFileLines,
      ignore: ['node_modules', 'dist', 'build', 'coverage'],
      boundaries: [],
    };
  }

  const currentIgnore = Array.isArray(configObj.ignore)
    ? configObj.ignore.filter((x): x is string => typeof x === 'string')
    : [];
  if (!currentIgnore.includes(relPath)) {
    currentIgnore.push(relPath);
  }
  configObj.ignore = currentIgnore;
  await writeFile(configPath, JSON.stringify(configObj, null, 2) + '\n', 'utf8');
}

async function appendToIgnoreFile(filePath: string, entries: string[]): Promise<number> {
  const existing = (await exists(filePath)) ? await readFile(filePath, 'utf8') : '';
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

async function syncAiIgnoreFiles(rootDir: string, entries: string[]): Promise<number> {
  const added = await appendToIgnoreFile(path.join(rootDir, '.aiignore'), entries);
  await appendToIgnoreFile(path.join(rootDir, '.cursorignore'), entries);
  return added;
}

export function activate(context: vscode.ExtensionContext): void {
  const diagnostics = vscode.languages.createDiagnosticCollection('archpilot');
  const treeProvider = new ArchPilotTreeProvider();
  const impactCodeLensProvider = new ArchPilotImpactCodeLensProvider();
  const statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  statusBar.command = 'archpilot.refresh';

  const fileTokenBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 99);
  fileTokenBar.command = 'archpilot.selectModelPreset';

  const updateActiveFileTokens = (editor?: vscode.TextEditor): void => {
    if (!editor || editor.document.uri.scheme !== 'file') {
      fileTokenBar.hide();
      return;
    }
    const text = editor.document.getText();
    const tokens = Math.ceil(text.length / 4);
    const isLarge = tokens >= DEFAULT_CONFIG.maxFileTokens;
    const cfg = vscode.workspace.getConfiguration('archpilot');
    const rate = cfg.get<number>('costPerMillionInputTokens', 3);
    const singleReadCost = (tokens * rate) / 1_000_000;

    fileTokenBar.text = isLarge
      ? `$(warning) ~${tokens.toLocaleString('en-US')} tok`
      : `$(file-code) ~${tokens.toLocaleString('en-US')} tok`;
    fileTokenBar.backgroundColor = isLarge
      ? new vscode.ThemeColor('statusBarItem.warningBackground')
      : undefined;
    fileTokenBar.tooltip = [
      `Active file: ${path.basename(editor.document.fileName)}`,
      `Estimated size: ~${tokens.toLocaleString('en-US')} tokens (~$${singleReadCost.toFixed(4)} per read at $${rate}/1M)`,
      isLarge
        ? 'Large file warning: attaching this file to AI chat will consume significant context tokens.'
        : 'Click to change model pricing preset.',
    ].join('\n');
    fileTokenBar.show();
  };

  let auditInFlight = false;
  let auditQueued = false;
  let debounceTimer: ReturnType<typeof setTimeout> | undefined;

  const applyAuditResults = (audits: FolderAudit[]): void => {
    treeProvider.setAudits(audits);
    void impactCodeLensProvider.refreshFolders(audits.map((a) => a.rootDir));

    if (audits.length === 1) {
      const r = audits[0].report;
      statusBar.text = `$(shield) ArchPilot: ${r.overallScore}/100`;
      statusBar.tooltip = `${audits[0].name}: Grade ${r.grade} (${r.summary.errors} errors, ${r.summary.warnings} warnings). Click to refresh.`;
    } else if (audits.length > 1) {
      const minScore = Math.min(...audits.map((a) => a.report.overallScore));
      statusBar.text = `$(shield) ArchPilot: ${minScore}/100 (${audits.length} repos)`;
      statusBar.tooltip = audits
        .map(
          (a) =>
            `${a.name}: ${a.report.overallScore}/100 (Grade ${a.report.grade}, ${a.report.summary.errors}E / ${a.report.summary.warnings}W)`
        )
        .join('\n');
    }
    statusBar.show();

    diagnostics.clear();
    const byFile = new Map<string, vscode.Diagnostic[]>();
    for (const { rootDir, report } of audits) {
      for (const finding of report.findings) {
        if (!finding.file) continue;
        const abs = path.join(rootDir, finding.file);
        const lineIdx = Math.max(0, (finding.line ?? 1) - 1);
        const diag = new vscode.Diagnostic(
          new vscode.Range(lineIdx, 0, lineIdx, 200),
          finding.suggestion ? `${finding.message} (${finding.suggestion})` : finding.message,
          toVsCodeSeverity(finding.severity)
        );
        diag.source = 'ArchPilot';
        diag.code = finding.id;
        const list = byFile.get(abs) ?? [];
        list.push(diag);
        byFile.set(abs, list);
      }
    }
    for (const [abs, list] of byFile.entries()) {
      diagnostics.set(vscode.Uri.file(abs), list);
    }
  };

  const runAudit = async (): Promise<void> => {
    if (auditInFlight) {
      auditQueued = true;
      return;
    }
    auditInFlight = true;
    const folders = vscode.workspace.workspaceFolders;
    if (!folders || folders.length === 0) {
      treeProvider.setAudits([]);
      diagnostics.clear();
      statusBar.hide();
      auditInFlight = false;
      return;
    }

    try {
      const cfg = vscode.workspace.getConfiguration('archpilot');
      const inputPerMillionUsd = cfg.get<number>('costPerMillionInputTokens', 3);
      const modelLabel = cfg.get<string>('modelPresetLabel', `Standard ($${inputPerMillionUsd}/1M)`);

      const total = folders.length;
      statusBar.text = `$(loading~spin) ArchPilot: Scanning${total > 1 ? ` (0/${total})` : '...'}`;
      statusBar.tooltip = `Scanning ${total} workspace ${total === 1 ? 'folder' : 'folders'}...`;
      statusBar.show();

      if (treeProvider.getAudits().length === 0) {
        treeProvider.setLoading(
          total === 1
            ? `Scanning ${folders[0].name}...`
            : `Scanning 0/${total} repositories...`
        );
      }

      let completed = 0;
      const orderedAudits: Array<FolderAudit | undefined> = new Array(total);

      await Promise.all(
        folders.map(async (folder, idx) => {
          const report = await auditRepository(folder.uri.fsPath, {
            inputPerMillionUsd,
            modelLabel,
          });
          orderedAudits[idx] = {
            name: folder.name,
            rootDir: folder.uri.fsPath,
            report,
          };
          completed += 1;
          if (total > 1 && completed < total) {
            const ready = orderedAudits.filter((a): a is FolderAudit => Boolean(a));
            statusBar.text = `$(loading~spin) ArchPilot: Scanning (${completed}/${total})`;
            treeProvider.setAudits(ready, `Scanning ${completed}/${total} repositories...`);
          }
        })
      );

      applyAuditResults(orderedAudits.filter((a): a is FolderAudit => Boolean(a)));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      void vscode.window.showErrorMessage(`ArchPilot audit failed: ${msg}`);
    } finally {
      auditInFlight = false;
      if (auditQueued) {
        auditQueued = false;
        void runAudit();
      }
    }
  };

  const rescanSingleProject = async (node?: CommandTarget): Promise<void> => {
    const target = await resolveAuditForNode(node, 'Select repository to rescan');
    if (!target) {
      await runAudit();
      return;
    }
    const cfg = vscode.workspace.getConfiguration('archpilot');
    const inputPerMillionUsd = cfg.get<number>('costPerMillionInputTokens', 3);
    const modelLabel = cfg.get<string>('modelPresetLabel', `Standard ($${inputPerMillionUsd}/1M)`);
    statusBar.text = `$(loading~spin) ArchPilot: Rescanning ${target.name}...`;
    statusBar.show();
    try {
      const report = await auditRepository(target.rootDir, { inputPerMillionUsd, modelLabel });
      const updated = treeProvider
        .getAudits()
        .map((a) => (a.rootDir === target.rootDir ? { ...a, report } : a));
      applyAuditResults(updated);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      void vscode.window.showErrorMessage(`ArchPilot rescan failed: ${msg}`);
    }
  };

  const scheduleAudit = (): void => {
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = undefined;
      void runAudit();
    }, 400);
  };

  const resolveAuditForNode = async (
    arg?: CommandTarget,
    placeHolder = 'Select project folder'
  ): Promise<FolderAudit | undefined> => {
    if (isTreeNode(arg) && arg.kind !== 'loading') return arg.audit;
    const audits = treeProvider.getAudits();
    let dir: string | undefined;
    if (isUriLike(arg)) {
      const folder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(arg.fsPath));
      dir = folder?.uri.fsPath ?? arg.fsPath;
    } else if (audits.length === 1) {
      return audits[0];
    } else {
      dir = await pickWorkspaceFolder(placeHolder);
    }
    if (!dir) return undefined;
    const normalized = path.resolve(dir);
    const cached = audits.find((a) => path.resolve(a.rootDir) === normalized);
    if (cached) return cached;

    const cfg = vscode.workspace.getConfiguration('archpilot');
    const inputPerMillionUsd = cfg.get<number>('costPerMillionInputTokens', 3);
    const modelLabel = cfg.get<string>('modelPresetLabel', `Standard ($${inputPerMillionUsd}/1M)`);
    const report = await auditRepository(normalized, { inputPerMillionUsd, modelLabel });
    return { name: path.basename(normalized), rootDir: normalized, report };
  };

  const handleAgentsMd = async (node?: CommandTarget): Promise<void> => {
    const rootDir =
      rootDirFromNode(node) ?? (await pickWorkspaceFolder('Select project folder for AGENTS.md'));
    if (!rootDir) return;
    await generateOrUpdateAgentsMd(rootDir, runAudit);
  };

  context.subscriptions.push(
    diagnostics,
    statusBar,
    fileTokenBar,
    vscode.window.registerTreeDataProvider('archpilot.auditView', treeProvider),
    vscode.languages.registerCodeActionsProvider(
      { scheme: 'file' },
      new ArchPilotCodeActionProvider(treeProvider),
      { providedCodeActionKinds: ArchPilotCodeActionProvider.providedCodeActionKinds }
    ),
    vscode.window.onDidChangeActiveTextEditor((editor) => updateActiveFileTokens(editor)),
    vscode.workspace.onDidChangeTextDocument((e) => {
      if (vscode.window.activeTextEditor?.document === e.document) {
        updateActiveFileTokens(vscode.window.activeTextEditor);
      }
    }),
    vscode.commands.registerCommand('archpilot.refresh', runAudit),
    vscode.commands.registerCommand('archpilot.rescanProject', rescanSingleProject),

    vscode.commands.registerCommand('archpilot.openGraph', async (node?: CommandTarget) => {
      const audit = await resolveAuditForNode(node, 'Select project folder to open Architecture Graph');
      if (!audit) return;
      await openArchitectureGraph(audit.rootDir, `${audit.report.overallScore}/100 (Grade ${audit.report.grade})`);
    }),

    vscode.commands.registerCommand('archpilot.checkBlastRadius', async (node?: CommandTarget) => {
      const audit = await resolveAuditForNode(node, 'Select project folder to check Git Diff & Blast Radius');
      if (audit) await showBlastRadiusPicker(audit);
    }),

    vscode.commands.registerCommand('archpilot.exportHtmlReport', async (node?: CommandTarget) => {
      const audit = await resolveAuditForNode(node, 'Select project folder to export Executive HTML Report');
      if (audit) await exportExecutiveHtmlReport(audit);
    }),

    vscode.commands.registerCommand('archpilot.generatePrBrief', async (node?: CommandTarget) => {
      const audit = await resolveAuditForNode(node, 'Select project folder to generate PR & QA Handoff Brief');
      if (audit) await generateAndCopyPrBrief(audit);
    }),

    vscode.commands.registerCommand('archpilot.auditDependencies', async (node?: CommandTarget) => {
      const audit = await resolveAuditForNode(node, 'Select project folder to audit dependency CVEs');
      if (audit) await runDependencyAuditPicker(audit);
    }),

    vscode.commands.registerCommand('archpilot.planMigration', async (node?: CommandTarget) => {
      const audit = await resolveAuditForNode(node, 'Select project folder to plan upgrade or migration');
      if (audit) await showMigrationPlanner(audit);
    }),

    vscode.commands.registerCommand('archpilot.compareBaseline', async (node?: CommandTarget) => {
      const audit = await resolveAuditForNode(node, 'Select project folder to compare architecture baseline');
      if (audit) await showBaselineComparisonPicker(audit);
    }),

    vscode.commands.registerCommand('archpilot.checkOpenApiDiff', async (node?: CommandTarget) => {
      const audit = await resolveAuditForNode(node, 'Select project folder to check API & DB breaking changes');
      if (audit) await showOpenApiDiffPicker(audit);
    }),

    vscode.commands.registerCommand('archpilot.showTrends', async (node?: CommandTarget) => {
      const audit = await resolveAuditForNode(node, 'Select project folder to view health & cost trends');
      if (audit) await showAuditTrendsInspector(audit);
    }),

    vscode.commands.registerCommand('archpilot.workspaceRollup', async () => {
      await showWorkspaceRollupInspector(treeProvider.getAudits());
    }),

    vscode.languages.registerCodeLensProvider({ scheme: 'file' }, impactCodeLensProvider),
    vscode.commands.registerCommand('archpilot.showFileImpact', showFileImpactInspector),
    vscode.commands.registerCommand('archpilot.checkEnvDrift', async (node?: CommandTarget) => {
      const audit = await resolveAuditForNode(node, 'Select project folder to check env var drift');
      if (audit) await showEnvDriftInspector(audit);
    }),
    vscode.commands.registerCommand('archpilot.installSkills', async (node?: CommandTarget) => {
      const audit = await resolveAuditForNode(node, 'Select project folder to install Agent Skills');
      if (audit) await installAgentSkillsPicker(audit);
    }),
    vscode.commands.registerCommand('archpilot.copyContextPack', handleCopyContextPackCommand),

    vscode.commands.registerCommand('archpilot.findOrphans', async (node?: CommandTarget) => {
      const audit = await resolveAuditForNode(node, 'Select project folder to find orphan / dead files');
      if (audit) await showOrphanFilesPicker(audit, runAudit);
    }),

    vscode.commands.registerCommand('archpilot.tokenBreakdown', async (node?: CommandTarget) => {
      const audit = await resolveAuditForNode(node, 'Select project folder to inspect token breakdown');
      if (audit) await showTokenBreakdownPicker(audit, runAudit);
    }),

    vscode.commands.registerCommand('archpilot.findUnusedDeps', async (node?: CommandTarget) => {
      const audit = await resolveAuditForNode(node, 'Select project folder to find unused dependencies');
      if (audit) await showUnusedDepsPicker(audit);
    }),

    vscode.commands.registerCommand('archpilot.checkBloat', async (node?: CommandTarget) => {
      const audit = await resolveAuditForNode(node, 'Select project folder to check over-engineering and bloat');
      if (audit) await showCodeBloatInspector(audit);
    }),

    vscode.commands.registerCommand('archpilot.generateAgentsMd', handleAgentsMd),
    vscode.commands.registerCommand('archpilot.updateAgentsMd', handleAgentsMd),
    vscode.commands.registerCommand('archpilot.manageAgentsMd', handleAgentsMd),

    vscode.commands.registerCommand('archpilot.initConfig', async (node?: CommandTarget) => {
      const rootDir = rootDirFromNode(node) ?? (await pickWorkspaceFolder('Select project folder for archpilot.json'));
      if (!rootDir) return;
      const target = path.join(rootDir, 'archpilot.json');
      if (await exists(target)) {
        void vscode.window.showInformationMessage('archpilot.json already exists in this folder.');
        return;
      }
      await writeFile(target, await generateSmartArchPilotConfig(rootDir), 'utf8');
      await openFileInEditor(target);
      await runAudit();
    }),

    vscode.commands.registerCommand('archpilot.generateArchMap', async (node?: CommandTarget) => {
      const rootDir = rootDirFromNode(node) ?? (await pickWorkspaceFolder('Select project folder for ARCHMAP.md'));
      if (!rootDir) return;
      const content = await generateArchMap(rootDir);
      const target = path.join(rootDir, 'ARCHMAP.md');
      await writeFile(target, content, 'utf8');
      await openFileInEditor(target);
      void vscode.window.showInformationMessage(
        `Generated ARCHMAP.md (~${Math.ceil(content.length / 4)} tokens) so AI agents can locate modules in 1 read.`
      );
    }),

    vscode.commands.registerCommand('archpilot.generateArchitectureMd', async (node?: CommandTarget) => {
      const rootDir = rootDirFromNode(node) ?? (await pickWorkspaceFolder('Select project folder for ARCHITECTURE.md'));
      if (!rootDir) return;
      const md = await generateArchitectureMd(rootDir);
      const target = path.join(rootDir, 'ARCHITECTURE.md');
      await writeFile(target, md, 'utf8');
      await openFileInEditor(target);
      void vscode.window.showInformationMessage(
        'Generated ARCHITECTURE.md with live Mermaid system & external integrations diagram.'
      );
    }),

    vscode.commands.registerCommand('archpilot.autoFixProject', async (node?: CommandTarget) => {
      const audit = await resolveAuditForNode(node, 'Select project folder to auto-fix');
      if (!audit) return;

      const created: string[] = [];
      const findingIds = new Set(audit.report.findings.map((f) => f.id));

      if (findingIds.has('missing-agent-instructions')) {
        const target = path.join(audit.rootDir, 'AGENTS.md');
        if (!(await exists(target))) {
          await writeFile(target, await generateAgentsMd(audit.rootDir), 'utf8');
          created.push('AGENTS.md');
        }
      }

      if (findingIds.has('no-boundary-rules')) {
        const target = path.join(audit.rootDir, 'archpilot.json');
        if (!(await exists(target))) {
          await writeFile(target, await generateSmartArchPilotConfig(audit.rootDir), 'utf8');
          created.push('archpilot.json');
        }
      }

      if (findingIds.has('missing-gitignore')) {
        const target = path.join(audit.rootDir, '.gitignore');
        if (!(await exists(target))) {
          await writeFile(target, generateGitignore(), 'utf8');
          created.push('.gitignore');
        }
      }

      await runAudit();

      if (created.length > 0) {
        void vscode.window.showInformationMessage(
          `ArchPilot created ${created.join(', ')} in ${audit.name}.`
        );
      } else {
        const action = await vscode.window.showInformationMessage(
          `No automatic file fixes left in ${audit.name}. Copy an AI Fix Prompt for the remaining findings?`,
          'Copy Fix Prompt'
        );
        if (action === 'Copy Fix Prompt') {
          await vscode.env.clipboard.writeText(generateFixPrompt(audit.report));
          void vscode.window.showInformationMessage('Copied AI Fix Prompt to clipboard.');
        }
      }
    }),

    vscode.commands.registerCommand('archpilot.quickFixFinding', async (node?: TreeNode) => {
      if (!node || node.kind !== 'finding') return;
      const { finding, audit } = node;

      if (finding.id === 'missing-agent-instructions') {
        const target = path.join(audit.rootDir, 'AGENTS.md');
        await writeFile(target, await generateAgentsMd(audit.rootDir), 'utf8');
        await openFileInEditor(target);
        await runAudit();
        return;
      }

      if (finding.id === 'no-boundary-rules') {
        const target = path.join(audit.rootDir, 'archpilot.json');
        await writeFile(target, await generateSmartArchPilotConfig(audit.rootDir), 'utf8');
        await openFileInEditor(target);
        await runAudit();
        return;
      }

      if (finding.id === 'missing-gitignore') {
        const target = path.join(audit.rootDir, '.gitignore');
        await writeFile(target, generateGitignore(), 'utf8');
        await openFileInEditor(target);
        await runAudit();
        return;
      }

      if (finding.id === 'exposed-secret-file' && finding.file) {
        await appendToIgnoreFile(path.join(audit.rootDir, '.gitignore'), [finding.file]);
        await runAudit();
        void vscode.window.showWarningMessage(
          `Added "${finding.file}" to .gitignore. Remember to run \`git rm --cached ${finding.file}\` if tracked and rotate exposed credentials.`
        );
        return;
      }

      if (finding.id === 'poisoned-agent-instructions' && finding.file) {
        const target = path.join(audit.rootDir, finding.file);
        const raw = await readFile(target, 'utf8');
        const cleaned = raw.replace(/[\u200B-\u200D\u202A-\u202E\u2066-\u2069]/g, '');
        await writeFile(target, cleaned, 'utf8');
        await openFileInEditor(target);
        await runAudit();
        void vscode.window.showInformationMessage(
          `Stripped hidden invisible Unicode characters from ${finding.file}.`
        );
        return;
      }

      if (finding.id === 'insecure-tls' && finding.file) {
        const target = path.join(audit.rootDir, finding.file);
        const raw = await readFile(target, 'utf8');
        const lines = raw.split(/\r?\n/);
        const idx = Math.max(0, (finding.line ?? 1) - 1);
        if (lines[idx]) {
          lines[idx] = lines[idx]
            .replace(/rejectUnauthorized\s*:\s*false/g, 'rejectUnauthorized: true')
            .replace(/\bverify\s*=\s*False\b/g, 'verify=True');
          await writeFile(target, lines.join('\n'), 'utf8');
          await openFileInEditor(target);
          await runAudit();
          void vscode.window.showInformationMessage(
            `Re-enabled TLS certificate verification in ${finding.file}:${finding.line ?? 1}.`
          );
          return;
        }
      }

      await vscode.env.clipboard.writeText(generateFixPrompt(audit.report, finding));
      void vscode.window.showInformationMessage('Copied targeted AI Fix Prompt to clipboard.');
    }),

    vscode.commands.registerCommand('archpilot.fixWithAiChat', async (node?: CommandTarget) => {
      let prompt: string;
      let label: string;
      if (isTreeNode(node) && node.kind === 'finding') {
        prompt = generateFixPrompt(node.audit.report, node.finding);
        label = `[${node.finding.id}]`;
      } else if (isTreeNode(node) && node.kind === 'category') {
        const scopedReport = { ...node.audit.report, findings: node.category.findings };
        prompt = generateFixPrompt(scopedReport);
        label = node.category.label;
      } else {
        const audit = await resolveAuditForNode(node, 'Select project folder to fix with AI Chat');
        if (!audit) return;
        prompt = generateFixPrompt(audit.report);
        label = audit.name;
      }

      try {
        await vscode.commands.executeCommand('workbench.action.chat.open', { query: prompt });
      } catch {
        await vscode.env.clipboard.writeText(prompt);
        void vscode.window.showInformationMessage(
          `Copied AI Fix Prompt for ${label} to clipboard: paste it into your AI chat.`
        );
      }
    }),

    vscode.commands.registerCommand('archpilot.ignoreFindingFile', async (node?: TreeNode) => {
      if (!node || node.kind !== 'finding' || !node.finding.file) return;
      await addIgnoreToConfig(node.audit.rootDir, node.finding.file);
      await runAudit();
      void vscode.window.showInformationMessage(
        `Added "${node.finding.file}" to archpilot.json ignore list.`
      );
    }),

    vscode.commands.registerCommand('archpilot.addToAiIgnore', async (node?: TreeNode) => {
      if (!node || node.kind !== 'finding' || !node.finding.file) return;
      await syncAiIgnoreFiles(node.audit.rootDir, [node.finding.file]);
      await runAudit();
      void vscode.window.showInformationMessage(
        `Added "${node.finding.file}" to .aiignore & .cursorignore to save AI agent tokens.`
      );
    }),

    vscode.commands.registerCommand('archpilot.selectModelPreset', async () => {
      await selectModelPresetPicker(async () => {
        updateActiveFileTokens(vscode.window.activeTextEditor);
        await runAudit();
      });
    }),

    vscode.commands.registerCommand('archpilot.optimizeTokenCost', async (node?: CommandTarget) => {
      const audit = await resolveAuditForNode(node, 'Select project folder to optimize token cost');
      if (!audit) return;

      const tf = audit.report.tokenFootprint;
      const savedEstimate = tf.costEstimate.potentialMonthlySavingsUsd;
      let addedCount = 0;

      if (tf.tokenSinks.length > 0) {
        addedCount = await syncAiIgnoreFiles(
          audit.rootDir,
          tf.tokenSinks.map((s) => s.file)
        );
      }

      await runAudit();

      const hasBloatedInstructions = audit.report.findings.some(
        (f) => f.id === 'instruction-token-budget'
      );
      const suggestArchMap =
        audit.report.summary.codeFiles >= 15 &&
        !(await exists(path.join(audit.rootDir, 'ARCHMAP.md')));

      const maybeGenerateArchMap = async (choice?: string): Promise<void> => {
        if (choice !== 'Generate ARCHMAP.md') return;
        const content = await generateArchMap(audit.rootDir);
        const target = path.join(audit.rootDir, 'ARCHMAP.md');
        await writeFile(target, content, 'utf8');
        await openFileInEditor(target);
      };

      if (addedCount > 0 && !hasBloatedInstructions) {
        const msg = `Added ${addedCount} large file${addedCount > 1 ? 's' : ''} to .aiignore & .cursorignore (est. savings ~$${savedEstimate.toFixed(2)}/mo/dev).`;
        const choice = suggestArchMap
          ? await vscode.window.showInformationMessage(msg, 'Generate ARCHMAP.md')
          : (void vscode.window.showInformationMessage(msg), undefined);
        await maybeGenerateArchMap(choice);
      } else if (hasBloatedInstructions) {
        const msg =
          addedCount > 0
            ? `Added ${addedCount} large files to .aiignore & .cursorignore. Always-on instructions are still ~${tf.alwaysOnInstructionTokens.toLocaleString('en-US')} tokens/turn. Copy a compression prompt?`
            : `Always-on instructions are ~${tf.alwaysOnInstructionTokens.toLocaleString('en-US')} tokens/turn (~$${tf.costEstimate.alwaysOnMonthlyUsd.toFixed(2)}/mo/dev). Copy a prompt to compress them by 50%?`;
        const buttons = suggestArchMap
          ? ['Copy Compression Prompt', 'Generate ARCHMAP.md']
          : ['Copy Compression Prompt'];
        const choice = await vscode.window.showInformationMessage(msg, ...buttons);
        if (choice === 'Copy Compression Prompt') {
          await vscode.env.clipboard.writeText(
            `Please compress the always-on AI instruction files (AGENTS.md / CLAUDE.md / .cursor/rules) in **${audit.name}** by ~50% (target under 2,500 total tokens) while keeping every critical command, architecture boundary, and convention intact. Move verbose examples into on-demand docs.`
          );
          void vscode.window.showInformationMessage('Copied instruction compression prompt to clipboard.');
        } else {
          await maybeGenerateArchMap(choice);
        }
      } else {
        const msg = `${audit.name} already has 0 unignored large files and lean instruction tokens.`;
        const choice = suggestArchMap
          ? await vscode.window.showInformationMessage(msg, 'Generate ARCHMAP.md')
          : (void vscode.window.showInformationMessage(msg), undefined);
        await maybeGenerateArchMap(choice);
      }
    }),

    vscode.commands.registerCommand('archpilot.copyFixPrompt', async (node?: CommandTarget) => {
      if (isTreeNode(node) && node.kind === 'finding') {
        await vscode.env.clipboard.writeText(generateFixPrompt(node.audit.report, node.finding));
        void vscode.window.showInformationMessage(
          `Copied AI Fix Prompt for [${node.finding.id}] to clipboard.`
        );
        return;
      }
      if (isTreeNode(node) && node.kind === 'category') {
        const scopedReport = { ...node.audit.report, findings: node.category.findings };
        await vscode.env.clipboard.writeText(generateFixPrompt(scopedReport));
        void vscode.window.showInformationMessage(
          `Copied AI Fix Prompt for ${node.category.label} (${node.category.findings.length} finding${node.category.findings.length > 1 ? 's' : ''}) to clipboard.`
        );
        return;
      }
      const audit = await resolveAuditForNode(node, 'Select project folder to copy fix prompt');
      if (!audit) return;
      await vscode.env.clipboard.writeText(generateFixPrompt(audit.report));
      void vscode.window.showInformationMessage(
        `Copied fix prompt for ${audit.name} to clipboard.`
      );
    }),

    vscode.commands.registerCommand('archpilot.copyBadge', async (node?: CommandTarget) => {
      const audit = await resolveAuditForNode(node, 'Select project folder to copy badge');
      if (!audit) return;
      await vscode.env.clipboard.writeText(generateReadmeBadge(audit.report));
      void vscode.window.showInformationMessage(
        `Copied README badge (${audit.report.overallScore}/100) to clipboard.`
      );
    }),

    vscode.workspace.onDidSaveTextDocument(() => {
      scheduleAudit();
    }),
    vscode.workspace.onDidChangeWorkspaceFolders(() => {
      scheduleAudit();
    }),
    {
      dispose: () => {
        if (debounceTimer) clearTimeout(debounceTimer);
      },
    }
  );

  updateActiveFileTokens(vscode.window.activeTextEditor);
  void runAudit();
}

export function deactivate(): void {
  // nothing to clean up
}
