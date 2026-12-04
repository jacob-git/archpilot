import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { loadConfig } from './config.js';
import { buildImportGraph } from './graph.js';
import { CODE_EXTENSIONS, scanWorkspace, toPosix } from './scanner.js';

export interface ContextPackDependency {
  file: string;
  estimatedTokens: number;
  exportsPreview: string[];
}

export interface MinimalContextPack {
  rootDir: string;
  targetFile: string;
  targetTokens: number;
  directDependencies: ContextPackDependency[];
  directDependents: string[];
  applicableBoundaries: Array<{ name: string; deny: string[]; message?: string }>;
  totalPackTokens: number;
  fullRepoTokens: number;
  tokensSaved: number;
  savingsPercent: number;
  estimatedCostUsd: number;
  markdown: string;
}

function estimateTokensFromText(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

function extractPublicSignatures(content: string, ext: string): string[] {
  const sigs: string[] = [];
  const lines = content.split(/\r?\n/);

  for (const raw of lines) {
    const trimmed = raw.trim();
    if (!trimmed) continue;

    if (ext === '.ts' || ext === '.tsx' || ext === '.js' || ext === '.jsx' || ext === '.mjs' || ext === '.cjs') {
      if (
        /^export\s+(?:default\s+)?(?:async\s+)?(?:function|class|interface|type|enum|const|let)\s+/.test(
          trimmed
        )
      ) {
        sigs.push(trimmed.slice(0, 140));
      }
    } else if (ext === '.py') {
      if (/^(?:async\s+)?def\s+[a-zA-Z][a-zA-Z0-9_]*\s*\(|^class\s+[a-zA-Z][a-zA-Z0-9_]*/.test(trimmed)) {
        sigs.push(trimmed.slice(0, 140));
      }
    } else if (ext === '.go') {
      if (/^func\s+(?:\([^)]+\)\s+)?[A-Z]|^type\s+[A-Z]/.test(trimmed)) {
        sigs.push(trimmed.slice(0, 140));
      }
    } else if (ext === '.java') {
      if (/^public\s+(?:static\s+)?(?:final\s+)?(?:class|interface|enum|record|[A-Za-z0-9_<>,\s]+\s+[a-zA-Z0-9_]+\s*\()/.test(trimmed)) {
        sigs.push(trimmed.slice(0, 140));
      }
    } else if (ext === '.rs') {
      if (/^pub\s+(?:async\s+)?(?:fn|struct|enum|trait|type)\s+/.test(trimmed)) {
        sigs.push(trimmed.slice(0, 140));
      }
    }

    if (sigs.length >= 25) break;
  }

  return sigs;
}

function globMatches(pattern: string, relPath: string): boolean {
  if (!pattern.includes('*')) {
    const clean = pattern.replace(/\/+$/, '');
    return relPath === clean || relPath.startsWith(`${clean}/`);
  }
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*/g, '___DOUBLE___')
    .replace(/\*/g, '[^/]*')
    .replace(/___DOUBLE___/g, '.*');
  return new RegExp(`^${escaped}$`).test(relPath);
}

export async function buildMinimalContextPack(
  rootDir: string,
  targetFileInput: string,
  inputPerMillionUsd = 3
): Promise<MinimalContextPack> {
  const resolvedRoot = path.resolve(rootDir);
  const absTarget = path.isAbsolute(targetFileInput)
    ? targetFileInput
    : path.resolve(resolvedRoot, targetFileInput);
  const relTarget = toPosix(path.relative(resolvedRoot, absTarget));

  const { config } = await loadConfig(resolvedRoot);
  const files = await scanWorkspace(resolvedRoot, config.ignore);
  const fileByRel = new Map(files.map((f) => [f.relPath, f]));
  const fileSet = new Set(files.map((f) => f.relPath));

  const targetContent = await readFile(absTarget, 'utf8');
  const targetTokens = estimateTokensFromText(targetContent);

  const fullRepoTokens = files
    .filter((f) => !f.aiIgnored && CODE_EXTENSIONS.has(f.ext))
    .reduce((sum, f) => sum + Math.max(1, Math.ceil(f.sizeBytes / 4)), 0);

  const edges = await buildImportGraph(files, fileSet);

  const directDepPaths = [
    ...new Set(
      edges
        .filter((e) => e.from === relTarget && e.resolved && e.resolved !== relTarget)
        .map((e) => e.resolved as string)
    ),
  ].sort();

  const directDependents = [
    ...new Set(
      edges
        .filter((e) => e.resolved === relTarget && e.from !== relTarget)
        .map((e) => e.from)
    ),
  ].sort();

  const directDependencies: ContextPackDependency[] = [];
  for (const depRel of directDepPaths.slice(0, 15)) {
    const depFile = fileByRel.get(depRel);
    if (!depFile || depFile.aiIgnored || depFile.sizeBytes > 200_000) continue;
    try {
      const content = await readFile(depFile.absPath, 'utf8');
      const exportsPreview = extractPublicSignatures(content, depFile.ext);
      const sigText = exportsPreview.join('\n');
      directDependencies.push({
        file: depRel,
        estimatedTokens: estimateTokensFromText(sigText || depRel),
        exportsPreview,
      });
    } catch {
      // skip unreadable file
    }
  }

  const applicableBoundaries = (config.boundaries ?? [])
    .filter((b) => globMatches(b.from, relTarget))
    .map((b) => ({
      name: b.name ?? `boundary:${b.from}`,
      deny: b.disallow,
      message: b.message,
    }));

  const ext = path.extname(relTarget).replace(/^\./, '') || 'text';
  const lines: string[] = [
    `# ArchPilot Minimal AI Context Pack: \`${relTarget}\``,
    '',
    '> Focused dependency slice generated offline by ArchPilot so your AI coding agent avoids scanning unrelated files.',
    '',
  ];

  if (applicableBoundaries.length > 0) {
    lines.push('## Architecture Guardrails (Must Obey)');
    for (const b of applicableBoundaries) {
      lines.push(
        `- **${b.name}:** Do NOT import from ${b.deny.map((d) => `\`${d}\``).join(', ')}${b.message ? ` — ${b.message}` : ''}`
      );
    }
    lines.push('');
  }

  if (directDependents.length > 0) {
    lines.push(`## Downstream Dependents (${directDependents.length} files import this module)`);
    for (const dep of directDependents.slice(0, 20)) {
      lines.push(`- \`${dep}\``);
    }
    lines.push('');
  }

  if (directDependencies.length > 0) {
    lines.push(`## Direct Dependency Contracts (${directDependencies.length} imported files)`);
    for (const dep of directDependencies) {
      lines.push(`### \`${dep.file}\``);
      if (dep.exportsPreview.length > 0) {
        lines.push('```', ...dep.exportsPreview, '```');
      } else {
        lines.push('_(no exported signatures extracted)_');
      }
      lines.push('');
    }
  }

  lines.push(`## Target File: \`${relTarget}\``, `\`\`\`${ext}`, targetContent.trimEnd(), '```', '');

  const markdown = lines.join('\n');
  const totalPackTokens = estimateTokensFromText(markdown);
  const tokensSaved = Math.max(0, fullRepoTokens - totalPackTokens);
  const savingsPercent =
    fullRepoTokens > 0 ? Math.max(0, Math.min(99.9, Number(((tokensSaved / fullRepoTokens) * 100).toFixed(1)))) : 0;
  const estimatedCostUsd = Number(((totalPackTokens / 1_000_000) * inputPerMillionUsd).toFixed(5));

  return {
    rootDir: resolvedRoot,
    targetFile: relTarget,
    targetTokens,
    directDependencies,
    directDependents,
    applicableBoundaries,
    totalPackTokens,
    fullRepoTokens,
    tokensSaved,
    savingsPercent,
    estimatedCostUsd,
    markdown,
  };
}
