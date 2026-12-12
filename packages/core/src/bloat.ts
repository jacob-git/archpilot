import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { loadConfig } from './config.js';
import { buildImportGraph } from './graph.js';
import { scanWorkspace } from './scanner.js';
import type { ScannedFile } from './types.js';

export interface StdlibReplaceableDep {
  name: string;
  version: string;
  manifestPath: string;
  ecosystem: 'npm' | 'python';
  replacement: string;
  reason: string;
}

export interface PassThroughWrapperInfo {
  file: string;
  kind: 'reexport-shim' | 'single-caller-wrapper';
  effectiveLines: number;
  estimatedTokens: number;
  soleCaller?: string;
  targets: string[];
  reason: string;
}

export interface SingleImplAbstractionInfo {
  name: string;
  kind: 'interface' | 'abstract-class';
  declaredIn: string;
  declaredLine: number;
  implementedIn: string;
  implementedClass: string;
  suggestion: string;
}

export interface CodeBloatReport {
  rootDir: string;
  totalFindings: number;
  estimatedRemovableTokens: number;
  stdlibReplaceableDeps: StdlibReplaceableDep[];
  passThroughWrappers: PassThroughWrapperInfo[];
  singleImplAbstractions: SingleImplAbstractionInfo[];
}

const NPM_STDLIB_REPLACEMENTS: Record<string, { replacement: string; reason: string }> = {
  'node-fetch': { replacement: 'native global fetch', reason: 'Node 18+ provides global fetch built in.' },
  'cross-fetch': { replacement: 'native global fetch', reason: 'Modern Node and browsers provide global fetch built in.' },
  'isomorphic-fetch': { replacement: 'native global fetch', reason: 'Modern Node and browsers provide global fetch built in.' },
  'whatwg-fetch': { replacement: 'native global fetch', reason: 'Modern browsers provide global fetch built in.' },
  request: { replacement: 'native global fetch', reason: 'Deprecated package; use built-in fetch.' },
  'request-promise': { replacement: 'native global fetch', reason: 'Deprecated package; use built-in fetch.' },
  'request-promise-native': { replacement: 'native global fetch', reason: 'Deprecated package; use built-in fetch.' },
  rimraf: { replacement: 'fs.rm(path, { recursive: true, force: true })', reason: 'Node 14.14+ includes recursive fs.rm().' },
  mkdirp: { replacement: 'fs.mkdir(path, { recursive: true })', reason: 'Node 10.12+ includes recursive fs.mkdir().' },
  uuid: { replacement: 'crypto.randomUUID()', reason: 'Node 19+/14.17+ and browsers provide crypto.randomUUID().' },
  'left-pad': { replacement: 'String.prototype.padStart()', reason: 'Built into JavaScript strings.' },
  'pad-left': { replacement: 'String.prototype.padStart()', reason: 'Built into JavaScript strings.' },
  'pad-right': { replacement: 'String.prototype.padEnd()', reason: 'Built into JavaScript strings.' },
  'is-odd': { replacement: 'n % 2 !== 0', reason: 'Trivial one-line arithmetic check.' },
  'is-even': { replacement: 'n % 2 === 0', reason: 'Trivial one-line arithmetic check.' },
  'is-number': { replacement: "typeof x === 'number' && Number.isFinite(x)", reason: 'Trivial built-in type check.' },
  'is-string': { replacement: "typeof x === 'string'", reason: 'Trivial built-in typeof check.' },
  'is-array': { replacement: 'Array.isArray()', reason: 'Built into standard JavaScript.' },
  isarray: { replacement: 'Array.isArray()', reason: 'Built into standard JavaScript.' },
  'is-plain-object': { replacement: 'Object.getPrototypeOf(v) === Object.prototype', reason: 'Small inline check replaces micro-dependency.' },
  'is-object': { replacement: "typeof v === 'object' && v !== null", reason: 'Trivial built-in check.' },
  'object-assign': { replacement: 'Object.assign() or { ...a, ...b }', reason: 'Built into standard JavaScript.' },
  'array-flatten': { replacement: 'Array.prototype.flat()', reason: 'Built into standard JavaScript.' },
  flatten: { replacement: 'Array.prototype.flat()', reason: 'Built into standard JavaScript.' },
  'lodash.get': { replacement: 'optional chaining (?.)', reason: 'Standard JS optional chaining replaces lodash.get.' },
  'lodash.assign': { replacement: 'Object.assign() or { ...a, ...b }', reason: 'Built into standard JavaScript.' },
  'lodash.clone': { replacement: 'structuredClone() or shallow spread', reason: 'Built into Node 17+ and modern browsers.' },
  'lodash.clonedeep': { replacement: 'structuredClone()', reason: 'Built into Node 17+ and modern browsers.' },
  'lodash.pick': { replacement: 'inline object destructuring', reason: 'Simple destructuring replaces single-purpose helper.' },
  'lodash.omit': { replacement: 'inline object rest destructuring', reason: 'Simple rest destructuring replaces single-purpose helper.' },
  'lodash.uniq': { replacement: '[...new Set(arr)]', reason: 'Built-in Set deduplicates arrays in one line.' },
  'lodash.isplainobject': { replacement: 'Object.getPrototypeOf(v) === Object.prototype', reason: 'Small inline check replaces micro-dependency.' },
  'clone-deep': { replacement: 'structuredClone()', reason: 'Built into Node 17+ and modern browsers.' },
  'deep-clone': { replacement: 'structuredClone()', reason: 'Built into Node 17+ and modern browsers.' },
  querystring: { replacement: 'URLSearchParams', reason: 'Standard WHATWG URLSearchParams is built in.' },
  'query-string': { replacement: 'URLSearchParams', reason: 'Standard WHATWG URLSearchParams is built in.' },
  'url-parse': { replacement: 'new URL()', reason: 'Standard WHATWG URL parser is built in.' },
  moment: { replacement: 'Intl.DateTimeFormat / native Date', reason: 'Moment is in maintenance mode; prefer Intl or lighter date helpers.' },
  'abort-controller': { replacement: 'global AbortController', reason: 'Built into Node 15+ and modern browsers.' },
  'form-data': { replacement: 'global FormData', reason: 'Built into Node 18+ and modern browsers.' },
  atob: { replacement: "global atob() or Buffer.from(..., 'base64')", reason: 'Built into Node 16+ and browsers.' },
  btoa: { replacement: "global btoa() or Buffer.from(...).toString('base64')", reason: 'Built into Node 16+ and browsers.' },
  'base-64': { replacement: 'global atob()/btoa() or Buffer', reason: 'Built into Node and browsers.' },
  promisify: { replacement: 'util.promisify()', reason: 'Built into node:util.' },
  'es6-promisify': { replacement: 'util.promisify()', reason: 'Built into node:util.' },
  pify: { replacement: 'util.promisify()', reason: 'Built into node:util.' },
};

const PYTHON_STDLIB_REPLACEMENTS: Record<string, { replacement: string; reason: string }> = {
  pathlib2: { replacement: 'pathlib (stdlib)', reason: 'Built into Python 3.4+.' },
  dataclasses: { replacement: 'dataclasses (stdlib)', reason: 'Built into Python 3.7+.' },
  enum34: { replacement: 'enum (stdlib)', reason: 'Built into Python 3.4+.' },
  futures: { replacement: 'concurrent.futures (stdlib)', reason: 'Built into Python 3.2+.' },
  mock: { replacement: 'unittest.mock (stdlib)', reason: 'Built into Python 3.3+.' },
  simplejson: { replacement: 'json (stdlib)', reason: 'Standard library json covers most use cases.' },
  six: { replacement: 'native Python 3 syntax', reason: 'Python 2 compatibility layer is unnecessary on Python 3.' },
};

const SKIP_PATH_RE =
  /(^|\/)(test|tests|__tests__|__mocks__|spec|specs|e2e|cypress|playwright|scripts|bin|pages|routes|api|migrations|prisma|examples|docs)\//i;
const SKIP_FILE_RE =
  /(\.(test|spec|stories|story|d|config|rc)\.[a-z0-9]+$|_test\.go$|^esbuild\.)/i;
const WRAPPER_SKIP_STEMS = new Set([
  'index',
  'main',
  'app',
  'server',
  'cli',
  'extension',
  'mod',
  'lib',
  '__init__',
  'types',
  'constants',
  'config',
]);
const WRAPPER_EXTS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.py']);
const TS_JS_WRAPPER_EXTS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs']);
const ABSTRACTION_EXTS = new Set(['.ts', '.tsx', '.java']);

function isTestPath(relPath: string): boolean {
  const base = path.posix.basename(relPath);
  return SKIP_PATH_RE.test(relPath) || SKIP_FILE_RE.test(base);
}

function normalizePythonName(name: string): string {
  return name.trim().toLowerCase().replace(/[-.]+/g, '_');
}

function parsePythonReqSpec(rawLine: string): { name: string; version: string } | undefined {
  const cleaned = rawLine.split('#')[0].split(';')[0].trim();
  if (!cleaned || cleaned.startsWith('-') || cleaned.startsWith('git+') || cleaned.startsWith('http')) {
    return undefined;
  }
  const m = /^([a-zA-Z0-9][a-zA-Z0-9._-]*)(?:\[[^\]]+\])?\s*([<>=!~^].*)?$/.exec(cleaned);
  if (!m) return undefined;
  return { name: m[1], version: (m[2] ?? '*').trim() };
}

function parsePyprojectDeps(content: string): Array<{ name: string; version: string }> {
  const results: Array<{ name: string; version: string }> = [];
  const pep621Match = /\bdependencies\s*=\s*\[([\s\S]*?)\]/m.exec(content);
  if (pep621Match) {
    const strRe = /['"]([^'"]+)['"]/g;
    let sm: RegExpExecArray | null;
    while ((sm = strRe.exec(pep621Match[1])) !== null) {
      const parsed = parsePythonReqSpec(sm[1]);
      if (parsed) results.push(parsed);
    }
  }
  const poetryMatch = /\[tool\.poetry\.dependencies\]([\s\S]*?)(?:\n\[|$)/.exec(content);
  if (poetryMatch) {
    for (const line of poetryMatch[1].split(/\r?\n/)) {
      const trimmed = line.split('#')[0].trim();
      if (!trimmed) continue;
      const kv = /^([a-zA-Z0-9][a-zA-Z0-9._-]*)\s*=\s*(.+)$/.exec(trimmed);
      if (!kv || kv[1].toLowerCase() === 'python') continue;
      results.push({ name: kv[1], version: kv[2].replace(/^['"]|['"]$/g, '').trim() });
    }
  }
  return results;
}

async function detectStdlibReplaceableDeps(files: ScannedFile[]): Promise<StdlibReplaceableDep[]> {
  const findings: StdlibReplaceableDep[] = [];

  const pkgFiles = files.filter(
    (f) => path.posix.basename(f.relPath) === 'package.json' && f.relPath.split('/').length <= 3
  );
  for (const pkgFile of pkgFiles) {
    let parsed: { dependencies?: Record<string, string> };
    try {
      parsed = JSON.parse(await readFile(pkgFile.absPath, 'utf8')) as {
        dependencies?: Record<string, string>;
      };
    } catch {
      continue;
    }
    for (const [depName, version] of Object.entries(parsed.dependencies ?? {})) {
      const rule = NPM_STDLIB_REPLACEMENTS[depName];
      if (!rule) continue;
      findings.push({
        name: depName,
        version,
        manifestPath: pkgFile.relPath,
        ecosystem: 'npm',
        replacement: rule.replacement,
        reason: rule.reason,
      });
    }
  }

  const hasPythonCode = files.some((f) => f.ext === '.py');
  const pyManifests = files.filter(
    (f) =>
      (path.posix.basename(f.relPath) === 'requirements.txt' ||
        path.posix.basename(f.relPath) === 'pyproject.toml') &&
      f.relPath.split('/').length <= 3
  );
  if (hasPythonCode && pyManifests.length > 0) {
    for (const manifest of pyManifests) {
      let content = '';
      try {
        content = await readFile(manifest.absPath, 'utf8');
      } catch {
        continue;
      }
      const deps =
        path.posix.basename(manifest.relPath) === 'requirements.txt'
          ? content
              .split(/\r?\n/)
              .map(parsePythonReqSpec)
              .filter((d): d is { name: string; version: string } => Boolean(d))
          : parsePyprojectDeps(content);

      for (const dep of deps) {
        const norm = normalizePythonName(dep.name);
        const rule = PYTHON_STDLIB_REPLACEMENTS[norm];
        if (!rule) continue;
        findings.push({
          name: dep.name,
          version: dep.version,
          manifestPath: manifest.relPath,
          ecosystem: 'python',
          replacement: rule.replacement,
          reason: rule.reason,
        });
      }
    }
  }

  findings.sort((a, b) => a.manifestPath.localeCompare(b.manifestPath) || a.name.localeCompare(b.name));
  return findings;
}

function getEffectiveLines(content: string): string[] {
  const result: string[] = [];
  for (const raw of content.split(/\r?\n/)) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    if (
      trimmed.startsWith('//') ||
      trimmed.startsWith('#') ||
      trimmed.startsWith('*') ||
      trimmed.startsWith('/*') ||
      trimmed.startsWith('*/')
    ) {
      continue;
    }
    result.push(trimmed);
  }
  return result;
}

const REEXPORT_LINE_RE = /^export\s+(?:type\s+)?(?:\*|\{[^}]*\})\s+from\s+['"]/;
const IMPORT_ONLY_LINE_RE = /^import\b/;
const RUNTIME_EXPORT_TS_RE =
  /^export\s+(?:async\s+function\b|function\b|const\b|let\b|var\b|class\b|default\b)/;
const RUNTIME_EXPORT_PY_RE = /^(?:async\s+def|def|class)\s+[a-zA-Z0-9_]+/;

async function detectPassThroughWrappers(
  files: ScannedFile[],
  fileSet: Set<string>
): Promise<PassThroughWrapperInfo[]> {
  const edges = await buildImportGraph(files, fileSet);
  const incomingByFile = new Map<string, Set<string>>();
  const outgoingLocalByFile = new Map<string, Set<string>>();

  for (const edge of edges) {
    if (!edge.resolved || edge.resolved === edge.from) continue;
    const outSet = outgoingLocalByFile.get(edge.from) ?? new Set<string>();
    outSet.add(edge.resolved);
    outgoingLocalByFile.set(edge.from, outSet);

    if (!isTestPath(edge.from)) {
      const inSet = incomingByFile.get(edge.resolved) ?? new Set<string>();
      inSet.add(edge.from);
      incomingByFile.set(edge.resolved, inSet);
    }
  }

  const wrappers: PassThroughWrapperInfo[] = [];

  await Promise.all(
    files.map(async (file) => {
      if (!WRAPPER_EXTS.has(file.ext)) return;
      if (file.sizeBytes > 50_000) return;
      if (isTestPath(file.relPath)) return;

      const stem = path.posix.basename(file.relPath, file.ext).toLowerCase();
      if (WRAPPER_SKIP_STEMS.has(stem)) return;

      const outgoing = [...(outgoingLocalByFile.get(file.relPath) ?? [])].sort();
      if (outgoing.length === 0) return;

      let content = '';
      try {
        content = await readFile(file.absPath, 'utf8');
      } catch {
        return;
      }

      const effective = getEffectiveLines(content);
      if (effective.length === 0 || effective.length > 25) return;

      const estimatedTokens = Math.max(1, Math.ceil(file.sizeBytes / 4));

      if (TS_JS_WRAPPER_EXTS.has(file.ext)) {
        const nonImport = effective.filter((l) => !IMPORT_ONLY_LINE_RE.test(l));
        if (nonImport.length > 0 && nonImport.every((l) => REEXPORT_LINE_RE.test(l))) {
          wrappers.push({
            file: file.relPath,
            kind: 'reexport-shim',
            effectiveLines: effective.length,
            estimatedTokens,
            targets: outgoing,
            reason: `Non-index file (${effective.length} effective lines) only re-exports from ${outgoing[0]}.`,
          });
          return;
        }
      }

      const incoming = incomingByFile.get(file.relPath);
      if (!incoming || incoming.size !== 1) return;

      const runtimeExportCount = effective.filter((l) =>
        file.ext === '.py' ? RUNTIME_EXPORT_PY_RE.test(l) : RUNTIME_EXPORT_TS_RE.test(l)
      ).length;
      if (runtimeExportCount < 1 || runtimeExportCount > 2) return;

      const soleCaller = [...incoming][0];
      wrappers.push({
        file: file.relPath,
        kind: 'single-caller-wrapper',
        effectiveLines: effective.length,
        estimatedTokens,
        soleCaller,
        targets: outgoing,
        reason: `Tiny module (${effective.length} effective lines, ${runtimeExportCount} export${runtimeExportCount === 1 ? '' : 's'}) imported only by ${soleCaller}.`,
      });
    })
  );

  wrappers.sort((a, b) => b.estimatedTokens - a.estimatedTokens || a.file.localeCompare(b.file));
  return wrappers;
}

interface AbstractionDecl {
  name: string;
  kind: 'interface' | 'abstract-class';
  file: string;
  line: number;
}

interface AbstractionImpl {
  targetName: string;
  className: string;
  file: string;
  isTest: boolean;
}

const DECL_INTERFACE_RE = /^\s*(?:export\s+)?(?:public\s+)?interface\s+([A-Z][A-Za-z0-9_]*)\b/;
const DECL_ABSTRACT_RE =
  /^\s*(?:export\s+)?(?:public\s+)?abstract\s+class\s+([A-Z][A-Za-z0-9_]*)\b/;
const CLASS_IMPLEMENTS_RE =
  /^\s*(?:export\s+)?(?:public\s+)?(?:abstract\s+)?class\s+([A-Za-z0-9_]+)[^{]*\bimplements\s+([A-Za-z0-9_,\s<>]+)/;
const CLASS_EXTENDS_RE =
  /^\s*(?:export\s+)?(?:public\s+)?(?:abstract\s+)?class\s+([A-Za-z0-9_]+)[^{]*\bextends\s+([A-Za-z0-9_]+)/;

async function detectSingleImplAbstractions(
  files: ScannedFile[]
): Promise<SingleImplAbstractionInfo[]> {
  const candidates = files.filter(
    (f) => ABSTRACTION_EXTS.has(f.ext) && !f.relPath.endsWith('.d.ts') && f.sizeBytes <= 300_000
  );

  const decls: AbstractionDecl[] = [];
  const impls: AbstractionImpl[] = [];

  await Promise.all(
    candidates.map(async (file) => {
      let content = '';
      try {
        content = await readFile(file.absPath, 'utf8');
      } catch {
        return;
      }

      const testFile = isTestPath(file.relPath);
      const lines = content.split(/\r?\n/);

      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];

        if (!testFile) {
          const ifaceMatch = DECL_INTERFACE_RE.exec(line);
          if (ifaceMatch) {
            decls.push({
              name: ifaceMatch[1],
              kind: 'interface',
              file: file.relPath,
              line: i + 1,
            });
          } else {
            const absMatch = DECL_ABSTRACT_RE.exec(line);
            if (absMatch) {
              decls.push({
                name: absMatch[1],
                kind: 'abstract-class',
                file: file.relPath,
                line: i + 1,
              });
            }
          }
        }

        const implMatch = CLASS_IMPLEMENTS_RE.exec(line);
        if (implMatch) {
          const className = implMatch[1];
          const rawList = implMatch[2].replace(/<[^>]*>/g, '');
          for (const item of rawList.split(',')) {
            const target = item.trim().split(/\s+/)[0];
            if (target) {
              impls.push({
                targetName: target,
                className,
                file: file.relPath,
                isTest: testFile,
              });
            }
          }
        }

        const extMatch = CLASS_EXTENDS_RE.exec(line);
        if (extMatch) {
          impls.push({
            targetName: extMatch[2],
            className: extMatch[1],
            file: file.relPath,
            isTest: testFile,
          });
        }
      }
    })
  );

  const implsByTarget = new Map<string, AbstractionImpl[]>();
  for (const impl of impls) {
    const list = implsByTarget.get(impl.targetName) ?? [];
    list.push(impl);
    implsByTarget.set(impl.targetName, list);
  }

  const declCountByName = new Map<string, number>();
  for (const decl of decls) {
    declCountByName.set(decl.name, (declCountByName.get(decl.name) ?? 0) + 1);
  }

  const results: SingleImplAbstractionInfo[] = [];
  for (const decl of decls) {
    if ((declCountByName.get(decl.name) ?? 0) > 1) continue;
    const matches = implsByTarget.get(decl.name) ?? [];
    if (matches.length !== 1) continue;
    const sole = matches[0];
    if (sole.isTest) continue;

    results.push({
      name: decl.name,
      kind: decl.kind,
      declaredIn: decl.file,
      declaredLine: decl.line,
      implementedIn: sole.file,
      implementedClass: sole.className,
      suggestion:
        decl.kind === 'interface'
          ? `Interface \`${decl.name}\` has only one implementation (\`${sole.className}\`); consider using the concrete class directly until a second implementation is needed.`
          : `Abstract class \`${decl.name}\` has only one subclass (\`${sole.className}\`); consider collapsing them into one concrete class.`,
    });
  }

  results.sort(
    (a, b) =>
      a.declaredIn.localeCompare(b.declaredIn) ||
      a.declaredLine - b.declaredLine ||
      a.name.localeCompare(b.name)
  );
  return results;
}

export async function analyzeCodeBloat(rootDir: string): Promise<CodeBloatReport> {
  const resolvedRoot = path.resolve(rootDir);
  const { config } = await loadConfig(resolvedRoot);
  const files = await scanWorkspace(resolvedRoot, config.ignore);
  const fileSet = new Set(files.map((f) => f.relPath));

  const [stdlibReplaceableDeps, passThroughWrappers, singleImplAbstractions] = await Promise.all([
    detectStdlibReplaceableDeps(files),
    detectPassThroughWrappers(files, fileSet),
    detectSingleImplAbstractions(files),
  ]);

  const totalFindings =
    stdlibReplaceableDeps.length + passThroughWrappers.length + singleImplAbstractions.length;
  const estimatedRemovableTokens = passThroughWrappers.reduce(
    (sum, w) => sum + w.estimatedTokens,
    0
  );

  return {
    rootDir: resolvedRoot,
    totalFindings,
    estimatedRemovableTokens,
    stdlibReplaceableDeps,
    passThroughWrappers,
    singleImplAbstractions,
  };
}
