import path from 'node:path';
import ts from 'typescript';
import type { ScannedFile } from './types.js';

export function extractJsImports(content: string, ext: string) {
  const source = ts.createSourceFile(`file${ext}`, content, ts.ScriptTarget.Latest);
  const imports: Array<{ specifier: string; line: number }> = [];

  function visit(node: ts.Node): void {
    let argument: ts.Node | undefined;
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      argument = node.moduleSpecifier;
    } else if (ts.isExternalModuleReference(node)) {
      argument = node.expression;
    } else if (ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === 'require'))) {
      argument = node.arguments[0];
    }
    if (argument && ts.isStringLiteralLike(argument)) {
      imports.push({
        specifier: argument.text,
        line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1,
      });
    }
    ts.forEachChild(node, visit);
  }

  visit(source);
  return imports;
}

export function createJsResolver(files: ScannedFile[]) {
  const byPath = new Map(files.map((file) => [path.normalize(file.absPath), file]));
  const host: ts.ModuleResolutionHost = {
    fileExists: (file) => byPath.has(path.normalize(file)),
    readFile: (file) => byPath.has(path.normalize(file)) ? ts.sys.readFile(file) : undefined,
  };
  const configHost: ts.ParseConfigFileHost = {
    ...ts.sys,
    ...host,
    useCaseSensitiveFileNames: ts.sys.useCaseSensitiveFileNames,
    readDirectory: () => [],
    onUnRecoverableConfigFileDiagnostic: () => {},
  };
  const defaults = { moduleResolution: ts.ModuleResolutionKind.Node10, allowJs: true };
  const optionsByDir = new Map<string, ts.CompilerOptions>();
  interface LocalPackage {
    dir: string;
    exports?: unknown;
    main?: unknown;
    types?: unknown;
  }
  const packages = new Map<string, LocalPackage | undefined>();

  for (const file of files) {
    if (path.basename(file.absPath) !== 'package.json') continue;
    try {
      const pkg = JSON.parse(ts.sys.readFile(file.absPath) ?? '{}');
      if (typeof pkg?.name !== 'string') continue;
      packages.set(pkg.name, packages.has(pkg.name) ? undefined : {
        dir: path.dirname(file.absPath),
        exports: pkg.exports,
        main: pkg.main,
        types: pkg.types,
      });
    } catch {
      // Malformed manifests cannot describe an import target.
    }
  }

  function optionsFor(dir: string): ts.CompilerOptions {
    const cached = optionsByDir.get(dir);
    if (cached) return cached;
    const configs = ['tsconfig.json', 'jsconfig.json'].map((name) => path.join(dir, name));
    const configFile = configs.find((file) => host.fileExists(file));
    const parent = path.dirname(dir);
    const options = configFile
      ? ts.getParsedCommandLineOfConfigFile(configFile, defaults, configHost)?.options ?? defaults
      : parent === dir ? defaults : optionsFor(parent);
    optionsByDir.set(dir, options);
    return options;
  }

  function resolve(candidate: string, from: string, options: ts.CompilerOptions) {
    const result = ts.resolveModuleName(candidate, from, options, host).resolvedModule;
    return result && byPath.get(path.normalize(result.resolvedFileName))?.relPath;
  }

  return (from: string, specifier: string): string | undefined => {
    const options = optionsFor(path.dirname(from));
    const resolved = resolve(specifier, from, options);
    if (resolved) return resolved;

    const name = specifier.split('/').slice(0, specifier.startsWith('@') ? 2 : 1).join('/');
    const pkg = packages.get(name);
    if (!pkg) return undefined;
    const subpath = specifier.slice(name.length + 1);
    const packageOptions = optionsFor(pkg.dir);
    const sourceDir = packageOptions.rootDir ?? path.join(pkg.dir, 'src');
    const exportKey = subpath ? `./${subpath}` : '.';
    const exports = pkg.exports;
    const exportValue = exports && typeof exports === 'object' && exportKey in exports
      ? (exports as Record<string, unknown>)[exportKey]
      : subpath ? undefined : exports;
    const declared = [
      ...exportTargets(exportValue),
      ...(subpath ? [] : [pkg.main, pkg.types]),
    ];
    for (const target of declared) {
      if (typeof target !== 'string') continue;
      const absolute = path.resolve(pkg.dir, target);
      if (!absolute.startsWith(pkg.dir + path.sep)) continue;
      const outputDir = packageOptions.outDir ?? path.join(pkg.dir, 'dist');
      const outputRelative = path.relative(outputDir, absolute);
      const source = !outputRelative.startsWith('..') && !path.isAbsolute(outputRelative)
        ? path.join(sourceDir, outputRelative.replace(/\.d\.(ts|mts|cts)$/, '.$1'))
        : absolute;
      const result = resolve(source, from, defaults) ?? resolve(absolute, from, defaults);
      if (result) return result;
    }
    return resolve(path.join(pkg.dir, subpath), from, defaults) ??
      resolve(path.join(sourceDir, subpath || 'index'), from, defaults) ??
      resolve(path.join(pkg.dir, 'src', subpath || 'index'), from, defaults);
  };
}

function exportTargets(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(exportTargets);
  if (!value || typeof value !== 'object') return [];
  const conditions = value as Record<string, unknown>;
  return ['types', 'import', 'require', 'node', 'default'].flatMap((key) => exportTargets(conditions[key]));
}
