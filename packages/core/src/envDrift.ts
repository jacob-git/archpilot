import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { loadConfig } from './config.js';
import { CODE_EXTENSIONS, scanWorkspace } from './scanner.js';

export interface EnvVarUsage {
  name: string;
  files: Array<{ file: string; line: number }>;
}

export interface EnvDriftReport {
  rootDir: string;
  envExamplePath?: string;
  documentedVars: string[];
  usedVars: EnvVarUsage[];
  undocumented: EnvVarUsage[];
  unusedDocumented: string[];
}

const BUILTIN_ENV_VARS = new Set([
  'NODE_ENV',
  'PATH',
  'HOME',
  'USER',
  'USERNAME',
  'PWD',
  'SHELL',
  'TERM',
  'CI',
  'TZ',
  'PORT',
  'HOST',
  'DEBUG',
  'LANG',
  'LC_ALL',
  'TMPDIR',
  'TEMP',
  'TMP',
  'GITHUB_TOKEN',
  'GITHUB_ACTIONS',
  'GITHUB_REPOSITORY',
  'GITHUB_REF',
  'GITHUB_SHA',
  'MODE',
  'DEV',
  'PROD',
  'SSR',
  'BASE_URL',
  'NODE_OPTIONS',
  'FORCE_COLOR',
  'NO_COLOR',
]);

const ENV_PATTERNS: RegExp[] = [
  // JS / TS
  /\bprocess\.env\.([A-Z][A-Z0-9_]{1,63})\b/g,
  /\bprocess\.env\[['"]([A-Z][A-Z0-9_]{1,63})['"]\]/g,
  /\bimport\.meta\.env\.([A-Z][A-Z0-9_]{1,63})\b/g,
  /\bDeno\.env\.get\(\s*['"]([A-Z][A-Z0-9_]{1,63})['"]\s*\)/g,
  // Python
  /\bos\.environ(?:\.get)?\s*[\[(]\s*['"]([A-Z][A-Z0-9_]{1,63})['"]/g,
  /\bos\.getenv\(\s*['"]([A-Z][A-Z0-9_]{1,63})['"]/g,
  // Go
  /\bos\.(?:Getenv|LookupEnv)\(\s*"([A-Z][A-Z0-9_]{1,63})"\s*\)/g,
  // Java / Spring
  /\bSystem\.getenv\(\s*"([A-Z][A-Z0-9_]{1,63})"\s*\)/g,
  /@Value\(\s*"\$\{([A-Z][A-Z0-9_]{1,63})(?::[^}]*)?\}"\s*\)/g,
  // Rust
  /\b(?:std::)?env::var\(\s*"([A-Z][A-Z0-9_]{1,63})"\s*\)/g,
  /\boption_env!\(\s*"([A-Z][A-Z0-9_]{1,63})"\s*\)/g,
];

function parseEnvFileKeys(content: string): string[] {
  const keys: string[] = [];
  for (const rawLine of content.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const m = /^(?:export\s+)?([A-Z][A-Z0-9_]{1,63})\s*=/.exec(trimmed);
    if (m) keys.push(m[1]);
  }
  return [...new Set(keys)].sort();
}

export async function analyzeEnvDrift(rootDir: string): Promise<EnvDriftReport> {
  const resolvedRoot = path.resolve(rootDir);
  const { config } = await loadConfig(resolvedRoot);
  const files = await scanWorkspace(resolvedRoot, config.ignore);

  // Locate .env.example / .env.sample / .env.template
  const envExampleFile = files.find((f) =>
    /^(?:\.env\.example|\.env\.sample|\.env\.template)$/i.test(path.basename(f.relPath)) &&
    f.relPath.split('/').length <= 2
  );

  let documentedVars: string[] = [];
  if (envExampleFile) {
    try {
      documentedVars = parseEnvFileKeys(await readFile(envExampleFile.absPath, 'utf8'));
    } catch {
      documentedVars = [];
    }
  }
  const documentedSet = new Set(documentedVars);

  // Scan source files (excluding test files so test fixtures don't pollute env drift)
  const usageMap = new Map<string, Array<{ file: string; line: number }>>();
  const codeFiles = files.filter(
    (f) =>
      CODE_EXTENSIONS.has(f.ext) &&
      f.sizeBytes <= 300_000 &&
      !/(^|\/)(test|tests|__tests__|spec)\b|\.(test|spec)\./i.test(f.relPath)
  );

  await Promise.all(
    codeFiles.map(async (f) => {
      let content: string;
      try {
        content = await readFile(f.absPath, 'utf8');
      } catch {
        return;
      }
      const lines = content.split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        const lineText = lines[i];
        const trimmed = lineText.trimStart();
        if (trimmed.startsWith('//') || trimmed.startsWith('#') || trimmed.startsWith('*')) continue;

        for (const re of ENV_PATTERNS) {
          re.lastIndex = 0;
          let m: RegExpExecArray | null;
          while ((m = re.exec(lineText)) !== null) {
            const varName = m[1];
            if (!varName || BUILTIN_ENV_VARS.has(varName)) continue;
            const list = usageMap.get(varName) ?? [];
            if (list.length < 15) {
              list.push({ file: f.relPath, line: i + 1 });
            }
            usageMap.set(varName, list);
          }
        }
      }
    })
  );

  const usedVars: EnvVarUsage[] = [...usageMap.entries()]
    .map(([name, refs]) => ({
      name,
      files: refs.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));

  const usedSet = new Set(usedVars.map((u) => u.name));
  const undocumented = usedVars.filter((u) => !documentedSet.has(u.name));
  const unusedDocumented = documentedVars.filter(
    (k) => !usedSet.has(k) && !BUILTIN_ENV_VARS.has(k)
  );

  return {
    rootDir: resolvedRoot,
    envExamplePath: envExampleFile?.relPath,
    documentedVars,
    usedVars,
    undocumented,
    unusedDocumented,
  };
}
