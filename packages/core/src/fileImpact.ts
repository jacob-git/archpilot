import path from 'node:path';
import { loadConfig } from './config.js';
import { buildImportGraph } from './graph.js';
import { CODE_EXTENSIONS, scanWorkspace } from './scanner.js';

export interface FileImpactInfo {
  file: string;
  directDependents: string[];
  transitiveDependents: string[];
  directDependencies: string[];
  impactedModules: string[];
  matchingTests: string[];
}

export interface FileImpactIndex {
  rootDir: string;
  byFile: Record<string, FileImpactInfo>;
}

const TEST_FILE_RE = /(^|\/)(test|tests|__tests__|spec)\b|\.(test|spec)\.[^.]+$/i;

function moduleForFile(relPath: string): string {
  const parts = relPath.split('/');
  if (parts.length <= 1) return '(root)';
  if ((parts[0] === 'packages' || parts[0] === 'apps' || parts[0] === 'services') && parts.length >= 2) {
    return `${parts[0]}/${parts[1]}`;
  }
  if (parts[0] === 'src' && parts.length >= 2) {
    return `src/${parts[1]}`;
  }
  return parts[0];
}

function baseStem(relPath: string): string {
  const base = path.posix.basename(relPath);
  return base.replace(/\.(test|spec)\.[^.]+$/i, '').replace(/\.[^.]+$/, '').toLowerCase();
}

export async function buildFileImpactIndex(rootDir: string): Promise<FileImpactIndex> {
  const resolvedRoot = path.resolve(rootDir);
  const { config } = await loadConfig(resolvedRoot);
  const files = await scanWorkspace(resolvedRoot, config.ignore);
  const codeFiles = files.filter((f) => CODE_EXTENSIONS.has(f.ext));
  const fileSet = new Set(files.map((f) => f.relPath));
  const edges = await buildImportGraph(files, fileSet);

  const forward = new Map<string, Set<string>>();
  const reverse = new Map<string, Set<string>>();

  for (const e of edges) {
    if (!e.resolved || e.resolved === e.from) continue;
    const fSet = forward.get(e.from) ?? new Set<string>();
    fSet.add(e.resolved);
    forward.set(e.from, fSet);

    const rSet = reverse.get(e.resolved) ?? new Set<string>();
    rSet.add(e.from);
    reverse.set(e.resolved, rSet);
  }

  const testFiles = codeFiles.filter((f) => TEST_FILE_RE.test(f.relPath)).map((f) => f.relPath);
  const testsByStem = new Map<string, string[]>();
  for (const tf of testFiles) {
    const stem = baseStem(tf);
    const arr = testsByStem.get(stem) ?? [];
    arr.push(tf);
    testsByStem.set(stem, arr);
  }

  const byFile: Record<string, FileImpactInfo> = {};

  for (const f of codeFiles) {
    const rel = f.relPath;
    if (TEST_FILE_RE.test(rel)) continue;

    const directAll = [...(reverse.get(rel) ?? [])];
    const directDependents = directAll.filter((d) => !TEST_FILE_RE.test(d)).sort();
    const directDependencies = [...(forward.get(rel) ?? [])].sort();

    // BFS for transitive dependents (non-test + test)
    const visited = new Set<string>();
    const queue = [...directAll];
    while (queue.length > 0) {
      const cur = queue.shift()!;
      if (visited.has(cur) || cur === rel) continue;
      visited.add(cur);
      for (const next of reverse.get(cur) ?? []) {
        if (!visited.has(next)) queue.push(next);
      }
    }

    const transitiveDependents = [...visited].filter((d) => !TEST_FILE_RE.test(d)).sort();
    const testHits = new Set<string>([...visited].filter((d) => TEST_FILE_RE.test(d)));
    for (const stemMatch of testsByStem.get(baseStem(rel)) ?? []) {
      testHits.add(stemMatch);
    }

    const impactedModules = [
      ...new Set(transitiveDependents.map(moduleForFile)),
    ].sort();

    byFile[rel] = {
      file: rel,
      directDependents,
      transitiveDependents,
      directDependencies,
      impactedModules,
      matchingTests: [...testHits].sort(),
    };
  }

  return { rootDir: resolvedRoot, byFile };
}
