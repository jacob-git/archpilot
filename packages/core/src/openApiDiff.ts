import { execFile } from 'node:child_process';
import path from 'node:path';
import { access, readFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { loadConfig } from './config.js';
import {
  diffGraphQlSchemas,
  diffProtoSchemas,
  type ContractBreakingRuleId,
  type OpenApiBreakingChange,
} from './contractDiff.js';
import { analyzeSqlMigrationSafety, diffPrismaSchemas } from './dbContractDiff.js';
import { scanWorkspace } from './scanner.js';

export type { ContractBreakingRuleId, OpenApiBreakingChange };

const execFileAsync = promisify(execFile);

export interface OpenApiDiffReport {
  rootDir: string;
  specsChecked: number;
  specsByKind?: {
    openapi: number;
    graphql: number;
    protobuf: number;
    database: number;
  };
  comparedAgainst: string;
  breakingChanges: OpenApiBreakingChange[];
  addedEndpoints: string[];
}

interface ParsedOperation {
  responses: Set<string>;
}

interface ParsedSchema {
  required: Set<string>;
  properties: Set<string>;
}

interface ParsedSpec {
  paths: Map<string, Map<string, ParsedOperation>>;
  schemas: Map<string, ParsedSchema>;
}

const HTTP_METHODS = new Set(['get', 'post', 'put', 'patch', 'delete', 'head', 'options', 'trace']);

function parseJsonSpec(raw: string): ParsedSpec | undefined {
  let obj: Record<string, unknown>;
  try {
    obj = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return undefined;
  }
  const paths = new Map<string, Map<string, ParsedOperation>>();
  const schemas = new Map<string, ParsedSchema>();

  const rawPaths = obj.paths;
  if (rawPaths && typeof rawPaths === 'object') {
    for (const [pKey, pathVal] of Object.entries(rawPaths as Record<string, unknown>)) {
      if (!pathVal || typeof pathVal !== 'object') continue;
      const methods = new Map<string, ParsedOperation>();
      for (const [mKey, opVal] of Object.entries(pathVal as Record<string, unknown>)) {
        const lower = mKey.toLowerCase();
        if (!HTTP_METHODS.has(lower) || !opVal || typeof opVal !== 'object') continue;
        const responses = new Set<string>();
        const rawRes = (opVal as Record<string, unknown>).responses;
        if (rawRes && typeof rawRes === 'object') {
          for (const code of Object.keys(rawRes as Record<string, unknown>)) {
            responses.add(code);
          }
        }
        methods.set(lower, { responses });
      }
      paths.set(pKey, methods);
    }
  }

  const rawSchemas =
    ((obj.components as Record<string, unknown> | undefined)?.schemas as Record<string, unknown> | undefined) ??
    (obj.definitions as Record<string, unknown> | undefined);
  if (rawSchemas && typeof rawSchemas === 'object') {
    for (const [sName, sVal] of Object.entries(rawSchemas)) {
      if (!sVal || typeof sVal !== 'object') continue;
      const sObj = sVal as Record<string, unknown>;
      const required = new Set<string>(
        Array.isArray(sObj.required)
          ? sObj.required.filter((x): x is string => typeof x === 'string')
          : []
      );
      const properties = new Set<string>(
        sObj.properties && typeof sObj.properties === 'object'
          ? Object.keys(sObj.properties as Record<string, unknown>)
          : []
      );
      schemas.set(sName, { required, properties });
    }
  }

  return { paths, schemas };
}

function unquote(val: string): string {
  const t = val.trim();
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
    return t.slice(1, -1);
  }
  return t;
}

function parseYamlSpec(raw: string): ParsedSpec {
  const paths = new Map<string, Map<string, ParsedOperation>>();
  const schemas = new Map<string, ParsedSchema>();
  const lines = raw.split(/\r?\n/);

  let section: 'none' | 'paths' | 'components' | 'schemas' = 'none';
  let currentPath: string | undefined;
  let pathIndent = -1;
  let currentMethod: string | undefined;
  let methodIndent = -1;
  let inResponses = false;
  let responsesIndent = -1;

  let schemasIndent = -1;
  let currentSchema: string | undefined;
  let schemaIndent = -1;
  let schemaSub: 'none' | 'required' | 'properties' = 'none';
  let schemaSubIndent = -1;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const indent = line.length - line.trimStart().length;

    if (indent === 0) {
      currentPath = undefined;
      currentMethod = undefined;
      inResponses = false;
      currentSchema = undefined;
      schemaSub = 'none';
      if (/^paths\s*:/.test(trimmed)) {
        section = 'paths';
      } else if (/^components\s*:/.test(trimmed)) {
        section = 'components';
      } else if (/^definitions\s*:/.test(trimmed)) {
        section = 'schemas';
        schemasIndent = 0;
      } else {
        section = 'none';
      }
      continue;
    }

    if (section === 'paths') {
      const keyMatch = /^(['"]?\/[^:'"]+['"]?)\s*:/.exec(trimmed);
      if (keyMatch && (pathIndent === -1 || indent <= pathIndent)) {
        pathIndent = indent;
        currentPath = unquote(keyMatch[1]);
        if (!paths.has(currentPath)) paths.set(currentPath, new Map());
        currentMethod = undefined;
        inResponses = false;
        continue;
      }
      if (currentPath && indent > pathIndent) {
        const mMatch = /^([a-zA-Z]+)\s*:/.exec(trimmed);
        if (mMatch && HTTP_METHODS.has(mMatch[1].toLowerCase()) && (methodIndent === -1 || indent <= methodIndent)) {
          methodIndent = indent;
          currentMethod = mMatch[1].toLowerCase();
          paths.get(currentPath)!.set(currentMethod, { responses: new Set() });
          inResponses = false;
          continue;
        }
        if (currentMethod && indent > methodIndent) {
          if (/^responses\s*:/.test(trimmed)) {
            inResponses = true;
            responsesIndent = indent;
            continue;
          }
          if (inResponses) {
            if (indent <= responsesIndent) {
              inResponses = false;
            } else {
              const codeMatch = /^['"]?([1-5][0-9]{2}|default)['"]?\s*:/.exec(trimmed);
              if (codeMatch) {
                paths.get(currentPath)!.get(currentMethod)!.responses.add(codeMatch[1]);
              }
            }
          }
        }
      }
      continue;
    }

    if (section === 'components') {
      if (/^schemas\s*:/.test(trimmed)) {
        section = 'schemas';
        schemasIndent = indent;
        schemaIndent = -1;
      }
      continue;
    }

    if (section === 'schemas') {
      if (indent <= schemasIndent) {
        section = 'components';
        currentSchema = undefined;
        schemaSub = 'none';
        continue;
      }
      const sKeyMatch = /^([a-zA-Z0-9_.-]+)\s*:/.exec(trimmed);
      if (sKeyMatch && (schemaIndent === -1 || indent <= schemaIndent)) {
        schemaIndent = indent;
        currentSchema = sKeyMatch[1];
        if (!schemas.has(currentSchema)) {
          schemas.set(currentSchema, { required: new Set(), properties: new Set() });
        }
        schemaSub = 'none';
        continue;
      }
      if (currentSchema && indent > schemaIndent) {
        if (/^required\s*:/.test(trimmed)) {
          schemaSub = 'required';
          schemaSubIndent = indent;
          // Handle inline required: [a, b]
          const inlineArr = /\[([^\]]+)\]/.exec(trimmed);
          if (inlineArr) {
            for (const item of inlineArr[1].split(',')) {
              const name = unquote(item);
              if (name) schemas.get(currentSchema)!.required.add(name);
            }
            schemaSub = 'none';
          }
          continue;
        }
        if (/^properties\s*:/.test(trimmed)) {
          schemaSub = 'properties';
          schemaSubIndent = indent;
          continue;
        }
        if (schemaSub === 'required') {
          if (indent <= schemaSubIndent) {
            schemaSub = 'none';
          } else {
            const listMatch = /^-\s+(.+)$/.exec(trimmed);
            if (listMatch) {
              schemas.get(currentSchema)!.required.add(unquote(listMatch[1]));
            }
          }
        } else if (schemaSub === 'properties') {
          if (indent <= schemaSubIndent) {
            schemaSub = 'none';
          } else if (indent === schemaSubIndent + 2) {
            const propMatch = /^(['"]?[a-zA-Z0-9_.-]+['"]?)\s*:/.exec(trimmed);
            if (propMatch) {
              schemas.get(currentSchema)!.properties.add(unquote(propMatch[1]));
            }
          }
        }
      }
    }
  }

  return { paths, schemas };
}

function parseOpenApiSpec(raw: string): ParsedSpec {
  const trimmed = raw.trimStart();
  if (trimmed.startsWith('{')) {
    return parseJsonSpec(raw) ?? { paths: new Map(), schemas: new Map() };
  }
  return parseYamlSpec(raw);
}

export function diffOpenApiSpecs(
  oldSpecRaw: string,
  newSpecRaw: string,
  filePath: string
): { breakingChanges: OpenApiBreakingChange[]; addedEndpoints: string[] } {
  const oldSpec = parseOpenApiSpec(oldSpecRaw);
  const newSpec = parseOpenApiSpec(newSpecRaw);
  const breakingChanges: OpenApiBreakingChange[] = [];
  const addedEndpoints: string[] = [];

  for (const [pKey, oldMethods] of oldSpec.paths.entries()) {
    const newMethods = newSpec.paths.get(pKey);
    if (!newMethods) {
      breakingChanges.push({
        file: filePath,
        ruleId: 'openapi-path-removed',
        severity: 'error',
        message: `Endpoint path "${pKey}" was removed.`,
        suggestion: 'Deprecate the path or bump the API major version instead of removing it.',
      });
      continue;
    }

    for (const [method, oldOp] of oldMethods.entries()) {
      const newOp = newMethods.get(method);
      if (!newOp) {
        breakingChanges.push({
          file: filePath,
          ruleId: 'openapi-method-removed',
          severity: 'error',
          message: `HTTP method "${method.toUpperCase()} ${pKey}" was removed.`,
          suggestion: 'Keep the operation with deprecated: true until consumers migrate.',
        });
        continue;
      }

      for (const code of oldOp.responses) {
        if (code.startsWith('2') && !newOp.responses.has(code)) {
          breakingChanges.push({
            file: filePath,
            ruleId: 'openapi-success-response-removed',
            severity: 'error',
            message: `Success response "${code}" was removed from ${method.toUpperCase()} ${pKey}.`,
            suggestion: 'Preserve existing 2xx response contracts for backward compatibility.',
          });
        }
      }
    }
  }

  for (const [pKey, newMethods] of newSpec.paths.entries()) {
    const oldMethods = oldSpec.paths.get(pKey);
    for (const method of newMethods.keys()) {
      if (!oldMethods || !oldMethods.has(method)) {
        addedEndpoints.push(`${method.toUpperCase()} ${pKey}`);
      }
    }
  }

  for (const [sName, oldSchema] of oldSpec.schemas.entries()) {
    const newSchema = newSpec.schemas.get(sName);
    if (!newSchema) {
      breakingChanges.push({
        file: filePath,
        ruleId: 'openapi-schema-removed',
        severity: 'error',
        message: `Schema "${sName}" was removed.`,
        suggestion: 'Retain the schema or version it to avoid breaking generated SDK clients.',
      });
      continue;
    }

    for (const prop of oldSchema.properties) {
      if (!newSchema.properties.has(prop)) {
        breakingChanges.push({
          file: filePath,
          ruleId: 'openapi-schema-property-removed',
          severity: 'warning',
          message: `Property "${prop}" was removed from schema "${sName}".`,
          suggestion: 'Mark the field deprecated before removing it from API payloads.',
        });
      }
    }

    for (const req of newSchema.required) {
      if (!oldSchema.required.has(req)) {
        breakingChanges.push({
          file: filePath,
          ruleId: 'openapi-schema-required-added',
          severity: 'error',
          message: `New required field "${req}" was added to schema "${sName}".`,
          suggestion: 'Make new fields optional with a safe server-side default to avoid breaking existing clients.',
        });
      }
    }
  }

  return { breakingChanges, addedEndpoints };
}

const MAX_CONTRACT_BYTES = 500_000;

export interface ContractDiffOptions {
  /** Git reference to compare against. */
  baseRef?: string;
  /** Git reference to inspect. Omit to inspect the working tree. */
  headRef?: string;
}

async function git(rootDir: string, ...args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, {
    cwd: rootDir,
    maxBuffer: 10 * 1024 * 1024,
  });
  return stdout;
}

async function resolveRef(rootDir: string, ref: string): Promise<string | undefined> {
  try {
    return (await git(rootDir, 'rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`)).trim();
  } catch {
    return undefined;
  }
}

async function gitShowFile(rootDir: string, ref: string, relPath: string): Promise<string | undefined> {
  try {
    return await git(rootDir, 'show', `${ref}:./${relPath}`);
  } catch {
    return undefined;
  }
}

function isOpenApiContent(raw: string): boolean {
  if (raw.trimStart().startsWith('{')) {
    try {
      const spec = JSON.parse(raw);
      return typeof spec?.openapi === 'string' || typeof spec?.swagger === 'string';
    } catch {
      return false;
    }
  }
  return /(^|\n)[ \t]*["']?(openapi|swagger)["']?[ \t]*:/i.test(raw);
}

function identifyContract(file: string, raw: string) {
  switch (path.posix.extname(file).toLowerCase()) {
    case '.graphql':
    case '.gql': return 'graphql';
    case '.proto': return 'protobuf';
    case '.prisma': return 'prisma';
    case '.sql': return 'sql';
    case '.json':
    case '.yml':
    case '.yaml': return isOpenApiContent(raw) ? 'openapi' : undefined;
  }
}

const CANDIDATE_EXT = /\.(?:ya?ml|json|graphql|gql|proto|prisma|sql)$/i;

export async function analyzeOpenApiBreakingChanges(
  rootDir: string,
  options: ContractDiffOptions = {}
): Promise<OpenApiDiffReport> {
  const gitHead = await resolveRef(rootDir, options.headRef ?? 'HEAD');
  if (options.headRef && !gitHead) throw new Error(`Unknown contract head ref: ${options.headRef}`);

  let comparedAgainst = options.baseRef ?? 'HEAD';
  let base = options.baseRef ? await resolveRef(rootDir, options.baseRef) : gitHead;
  if (options.baseRef && !base) throw new Error(`Unknown contract base ref: ${options.baseRef}`);

  if (!options.baseRef && gitHead) {
    const dirty = !options.headRef && await git(rootDir, 'status', '--porcelain', '-z', '--', '.');
    if (!dirty) {
      const refs = ['origin/main', 'origin/master', 'main', 'master', `${options.headRef ?? 'HEAD'}^1`];
      for (const ref of refs) {
        const candidate = await resolveRef(rootDir, ref);
        if (!candidate || candidate === gitHead) continue;
        try {
          const ancestor = (await git(rootDir, 'merge-base', candidate, gitHead)).trim();
          if (ancestor === gitHead) continue;
          base = ancestor;
          comparedAgainst = ancestor === candidate ? ref : ancestor;
          break;
        } catch {
          // Try the next available comparison base.
        }
      }
    }
  }

  const currentFiles = new Map<string, string>();
  if (options.headRef && gitHead) {
    const entries = await git(rootDir, 'ls-tree', '-r', '-z', '--name-only', gitHead, '--', '.');
    for (const file of entries.split('\0')) {
      if (CANDIDATE_EXT.test(file)) currentFiles.set(file, file);
    }
  } else {
    const { config } = await loadConfig(rootDir);
    for (const file of await scanWorkspace(rootDir, config.ignore)) {
      if (CANDIDATE_EXT.test(file.relPath) && file.sizeBytes <= MAX_CONTRACT_BYTES) {
        currentFiles.set(file.relPath, file.absPath);
      }
    }
  }

  const changed = base
    ? (await git(rootDir, 'diff', '--relative', '--no-renames', '--name-only', '--diff-filter=AMD', '-z',
      base, ...(options.headRef && gitHead ? [gitHead] : []), '--', '.')).split('\0')
    : [];
  const changedFiles = new Set(changed);
  const deleted = changed.filter((file) => CANDIDATE_EXT.test(file) && !currentFiles.has(file));
  if (!options.headRef) {
    for (const file of deleted.slice()) {
      // An ignored or oversized working-tree file is not a deleted contract.
      try {
        await access(path.join(rootDir, file));
        deleted.splice(deleted.indexOf(file), 1);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    }
  }
  const candidates = [...new Set([...currentFiles.keys(), ...deleted])].sort();
  const breakingChanges: OpenApiBreakingChange[] = [];
  const addedEndpoints: string[] = [];
  const specsByKind = { openapi: 0, graphql: 0, protobuf: 0, database: 0 };
  let specsChecked = 0;

  for (const file of candidates) {
    const currentPath = currentFiles.get(file);
    const currentRaw = currentPath === undefined ? undefined : options.headRef && gitHead
      ? await gitShowFile(rootDir, gitHead, file)
      : await readFile(currentPath, 'utf8');
    if (currentRaw !== undefined && Buffer.byteLength(currentRaw) > MAX_CONTRACT_BYTES) continue;
    const currentKind = currentRaw === undefined ? undefined : identifyContract(file, currentRaw);
    if (!currentKind && !changedFiles.has(file)) continue;

    const baselineRaw = base ? await gitShowFile(rootDir, base, file) : undefined;
    const baselineKind = baselineRaw !== undefined && Buffer.byteLength(baselineRaw) <= MAX_CONTRACT_BYTES
      ? identifyContract(file, baselineRaw)
      : undefined;
    const kind = currentKind ?? baselineKind;
    if (!kind) continue;

    specsChecked += 1;
    specsByKind[kind === 'sql' || kind === 'prisma' ? 'database' : kind] += 1;
    if (baselineRaw === currentRaw) continue;
    if (!currentKind && baselineKind && baselineKind !== 'sql') {
      breakingChanges.push({
        file,
        ruleId: 'contract-removed',
        severity: 'error',
        message: `Contract "${file}" was removed.`,
        suggestion: 'Preserve the contract until consumers migrate, or version the change.',
      });
      continue;
    }
    if (currentRaw === undefined || (kind !== 'sql' && (!baselineKind || baselineRaw === undefined))) continue;

    const diff = kind === 'sql'
      ? analyzeSqlMigrationSafety(currentRaw, file)
      : kind === 'graphql'
        ? diffGraphQlSchemas(baselineRaw!, currentRaw, file)
        : kind === 'protobuf'
          ? diffProtoSchemas(baselineRaw!, currentRaw, file)
          : kind === 'prisma'
            ? diffPrismaSchemas(baselineRaw!, currentRaw, file)
            : diffOpenApiSpecs(baselineRaw!, currentRaw, file);
    breakingChanges.push(...diff.breakingChanges);
    addedEndpoints.push(...diff.addedEndpoints);
  }

  return { rootDir, specsChecked, specsByKind, comparedAgainst, breakingChanges, addedEndpoints };
}
