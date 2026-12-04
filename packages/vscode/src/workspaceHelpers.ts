import * as vscode from 'vscode';
import type { Finding } from '@archpilot/core';
import type { TreeNode } from './types.js';

export function toVsCodeSeverity(sev: Finding['severity']): vscode.DiagnosticSeverity {
  if (sev === 'error') return vscode.DiagnosticSeverity.Error;
  if (sev === 'warning') return vscode.DiagnosticSeverity.Warning;
  return vscode.DiagnosticSeverity.Information;
}

export async function pickWorkspaceFolder(placeHolder: string): Promise<string | undefined> {
  const folders = vscode.workspace.workspaceFolders;
  if (!folders || folders.length === 0) return undefined;
  if (folders.length === 1) return folders[0].uri.fsPath;
  const picked = await vscode.window.showQuickPick(
    folders.map((f) => ({
      label: f.name,
      description: f.uri.fsPath,
      fsPath: f.uri.fsPath,
    })),
    { placeHolder }
  );
  return picked?.fsPath;
}

export interface UriLike {
  fsPath: string;
  scheme?: string;
}

export type CommandTarget = TreeNode | vscode.Uri | UriLike;

export function isUriLike(arg: unknown): arg is UriLike {
  return (
    typeof arg === 'object' &&
    arg !== null &&
    'fsPath' in arg &&
    typeof (arg as { fsPath: unknown }).fsPath === 'string'
  );
}

export function isTreeNode(arg: unknown): arg is TreeNode {
  return (
    typeof arg === 'object' &&
    arg !== null &&
    'kind' in arg &&
    typeof (arg as { kind: unknown }).kind === 'string'
  );
}

export function rootDirFromNode(arg?: CommandTarget): string | undefined {
  if (!arg) return undefined;
  if (isUriLike(arg)) {
    const folder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(arg.fsPath));
    return folder?.uri.fsPath ?? arg.fsPath;
  }
  if (isTreeNode(arg) && arg.kind !== 'loading') return arg.audit.rootDir;
  return undefined;
}
