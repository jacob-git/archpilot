import * as vscode from 'vscode';
import * as path from 'node:path';
import { access } from 'node:fs/promises';
import {
  buildFileImpactIndex,
  type FileImpactIndex,
  type FileImpactInfo,
} from '@archpilot/core';
import { openInspectorPanel } from './reportView.js';
import { showMinimalContextPackInspector } from './workspaceViews.js';

function toPosix(p: string): string {
  return p.split(path.sep).join('/');
}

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

export class ArchPilotImpactCodeLensProvider implements vscode.CodeLensProvider {
  private readonly _onDidChange = new vscode.EventEmitter<void>();
  public readonly onDidChangeCodeLenses = this._onDidChange.event;
  private readonly cache = new Map<string, FileImpactIndex>();

  public async refreshFolders(rootDirs: string[]): Promise<void> {
    await Promise.all(
      rootDirs.map(async (dir) => {
        try {
          const idx = await buildFileImpactIndex(dir);
          this.cache.set(dir, idx);
        } catch {
          // ignore unreadable workspace
        }
      })
    );
    this._onDidChange.fire();
  }

  public provideCodeLenses(document: vscode.TextDocument): vscode.CodeLens[] {
    if (document.uri.scheme !== 'file') return [];
    const enabled = vscode.workspace
      .getConfiguration('archpilot')
      .get<boolean>('enableImpactCodeLens', true);
    if (!enabled) return [];

    const folder = vscode.workspace.getWorkspaceFolder(document.uri);
    if (!folder) return [];

    const index = this.cache.get(folder.uri.fsPath);
    if (!index) return [];

    const relPath = toPosix(path.relative(folder.uri.fsPath, document.uri.fsPath));
    const info = index.byFile[relPath];
    if (!info) return [];

    const depCount = info.transitiveDependents.length;
    const testCount = info.matchingTests.length;
    if (depCount === 0 && testCount === 0) return [];

    const modCount = info.impactedModules.length;
    const icon = depCount > 0 && testCount === 0 ? '$(warning)' : '$(shield)';
    const depPart =
      depCount > 0
        ? `${depCount} dependent${depCount === 1 ? '' : 's'}${modCount > 0 ? ` (${modCount} module${modCount === 1 ? '' : 's'})` : ''}`
        : '0 dependents';
    const testPart = `${testCount} matching test${testCount === 1 ? '' : 's'}`;

    const range = new vscode.Range(0, 0, 0, 0);
    return [
      new vscode.CodeLens(range, {
        title: `${icon} ArchPilot: ${depPart} · ${testPart}`,
        tooltip: 'Click to inspect downstream blast radius and matching tests',
        command: 'archpilot.showFileImpact',
        arguments: [folder.uri.fsPath, info],
      }),
    ];
  }
}

export async function showFileImpactInspector(
  rootDir: string,
  info: FileImpactInfo
): Promise<void> {
  const transitiveOnly = info.transitiveDependents.filter(
    (f) => !info.directDependents.includes(f)
  );

  openInspectorPanel(
    {
      viewId: `file-impact-${rootDir}-${info.file}`,
      tabTitle: `Impact: ${path.basename(info.file)}`,
      heading: `File Blast Radius: ${info.file}`,
      subheading:
        info.transitiveDependents.length > 0
          ? `Editing this file can impact ${info.transitiveDependents.length} file${info.transitiveDependents.length === 1 ? '' : 's'} across ${info.impactedModules.length} module${info.impactedModules.length === 1 ? '' : 's'}`
          : 'No downstream files import this file directly.',
      metrics: [
        {
          label: 'Direct Dependents',
          value: String(info.directDependents.length),
          tone: info.directDependents.length > 5 ? 'warn' : 'info',
        },
        {
          label: 'Transitive Impact',
          value: String(info.transitiveDependents.length),
          tone: info.transitiveDependents.length > 10 ? 'error' : info.transitiveDependents.length > 0 ? 'warn' : 'ok',
        },
        {
          label: 'Impacted Modules',
          value: String(info.impactedModules.length),
          tone: 'info',
        },
        {
          label: 'Matching Tests',
          value: String(info.matchingTests.length),
          tone: info.matchingTests.length === 0 && info.transitiveDependents.length > 0 ? 'warn' : 'ok',
        },
      ],
      headerActions: [
        { id: 'contextPack', label: 'Open Minimal AI Context Pack', primary: true },
        { id: 'openTarget', label: 'Open File' },
      ],
      sections: [
        {
          title: `Matching Tests to Run (${info.matchingTests.length})`,
          rows: info.matchingTests.map((t) => ({
            title: t,
            badge: { text: 'Test', tone: 'ok' },
            actions: [{ id: 'open', label: 'Open', payload: t }],
          })),
        },
        {
          title: `Direct Dependents (${info.directDependents.length})`,
          subtitle: 'Files that directly import this file',
          rows: info.directDependents.map((d) => ({
            title: d,
            badge: { text: 'Direct', tone: 'warn' },
            actions: [{ id: 'open', label: 'Open', payload: d }],
          })),
        },
        {
          title: `Transitive Dependents (${transitiveOnly.length})`,
          subtitle: 'Downstream files impacted indirectly',
          rows: transitiveOnly.map((d) => ({
            title: d,
            badge: { text: 'Transitive', tone: 'info' },
            actions: [{ id: 'open', label: 'Open', payload: d }],
          })),
        },
        {
          title: `Direct Dependencies (${info.directDependencies.length})`,
          rows: info.directDependencies.map((d) => ({
            title: d,
            badge: { text: 'Import', tone: 'default' },
            actions: [{ id: 'open', label: 'Open', payload: d }],
          })),
        },
      ],
    },
    async (actionId, payload) => {
      if (actionId === 'contextPack') {
        await showMinimalContextPackInspector(rootDir, info.file);
      } else if (actionId === 'openTarget') {
        await openRelFile(rootDir, info.file);
      } else if (actionId === 'open' && payload) {
        await openRelFile(rootDir, payload);
      }
    }
  );
}
