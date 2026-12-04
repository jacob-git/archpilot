import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { ArchPilotConfig, BoundaryRule, MigrationRuleConfig } from './types.js';

export const DEFAULT_CONFIG: ArchPilotConfig = {
  maxFileLines: 800,
  maxInstructionTokens: 3000,
  maxFileTokens: 12000,
  ignore: [
    'node_modules',
    '.git',
    'dist',
    'build',
    'out',
    'coverage',
    '.next',
    '.nuxt',
    '.turbo',
    '.cache',
    '.venv',
    'venv',
    '__pycache__',
    'target',
    'vendor',
    'DerivedData',
    'Pods',
    '.gradle',
    '.expo',
    '.swiftpm',
    'xcuserdata',
  ],
  boundaries: [],
};

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isText(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(isText);
}

function isBoundary(value: unknown): value is BoundaryRule {
  return isObject(value) && isText(value.from) &&
    isStringArray(value.disallow) && value.disallow.length > 0 &&
    (value.name === undefined || isText(value.name)) &&
    (value.message === undefined || typeof value.message === 'string');
}

function isMigration(value: unknown): value is MigrationRuleConfig {
  return isObject(value) && isText(value.name) &&
    (value.forbidImports === undefined || isStringArray(value.forbidImports)) &&
    (value.forbidPatterns === undefined || isStringArray(value.forbidPatterns)) &&
    (value.suggestion === undefined || typeof value.suggestion === 'string');
}

export async function loadConfig(rootDir: string): Promise<{
  config: ArchPilotConfig;
  hasConfigFile: boolean;
}> {
  const configPath = path.join(rootDir, 'archpilot.json');
  let raw: string;
  try {
    raw = await readFile(configPath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { config: { ...DEFAULT_CONFIG }, hasConfigFile: false };
    }
    throw new Error(`Cannot read ${configPath}`, { cause: error });
  }

  const invalid = (detail: string) => new Error(`Invalid ${configPath}: ${detail}`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw invalid('expected valid JSON.');
  }
  if (!isObject(parsed)) throw invalid('expected a JSON object.');

  function limit(key: 'maxFileLines' | 'maxInstructionTokens' | 'maxFileTokens'): number {
    const value = parsedConfig[key];
    if (value === undefined) return DEFAULT_CONFIG[key];
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
      throw invalid(`${key} must be a positive number.`);
    }
    return value;
  }

  function rules<T>(key: 'boundaries' | 'migrations', isRule: (value: unknown) => value is T): T[] {
    const value = parsedConfig[key];
    if (value === undefined) return [];
    if (!Array.isArray(value)) throw invalid(`${key} must be an array.`);
    return value.map((rule: unknown, index) => {
      if (!isRule(rule)) throw invalid(`${key}[${index}] is not a valid rule.`);
      return rule;
    });
  }

  const parsedConfig = parsed;
  const { ignore } = parsedConfig;
  if (ignore !== undefined && !isStringArray(ignore)) {
    throw invalid('ignore must be an array of nonempty strings.');
  }

  const migrations = rules('migrations', isMigration);
  for (const [index, migration] of migrations.entries()) {
    for (const [patternIndex, pattern] of (migration.forbidPatterns ?? []).entries()) {
      try {
        new RegExp(pattern);
      } catch {
        throw invalid(`migrations[${index}].forbidPatterns[${patternIndex}] is not a valid regular expression.`);
      }
    }
  }

  return {
    hasConfigFile: true,
    config: {
      maxFileLines: limit('maxFileLines'),
      maxInstructionTokens: limit('maxInstructionTokens'),
      maxFileTokens: limit('maxFileTokens'),
      ignore: [...new Set([...DEFAULT_CONFIG.ignore, ...(ignore ?? [])])],
      boundaries: rules('boundaries', isBoundary),
      migrations,
    },
  };
}
