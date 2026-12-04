import { extractBraceBlock, type OpenApiBreakingChange } from './contractDiff.js';

// ---------------------------------------------------------------------------
// Prisma Schema Breaking-Change Diff
// ---------------------------------------------------------------------------

interface PrismaField {
  type: string;
  isOptional: boolean;
  isList: boolean;
  hasDefault: boolean;
  isRelation: boolean;
}

interface ParsedPrisma {
  models: Map<string, Map<string, PrismaField>>;
  enums: Map<string, Set<string>>;
}

function parsePrismaSchema(raw: string): ParsedPrisma {
  const src = raw
    .split(/\r?\n/)
    .map((l) => l.replace(/\/\/.*$/, ''))
    .join('\n');

  const models = new Map<string, Map<string, PrismaField>>();
  const enums = new Map<string, Set<string>>();

  const blockRe = /\b(model|enum)\s+([A-Za-z_][A-Za-z0-9_]*)\s*\{/g;
  let m: RegExpExecArray | null;
  while ((m = blockRe.exec(src)) !== null) {
    const kind = m[1] as 'model' | 'enum';
    const name = m[2];
    const openIdx = m.index + m[0].length - 1;
    const { body, endIdx } = extractBraceBlock(src, openIdx);
    blockRe.lastIndex = endIdx + 1;

    if (kind === 'enum') {
      const vals = enums.get(name) ?? new Set<string>();
      for (const line of body.split(/\r?\n/)) {
        const tok = line.trim().split(/[\s@]/)[0];
        if (tok && /^[A-Za-z_][A-Za-z0-9_]*$/.test(tok)) vals.add(tok);
      }
      enums.set(name, vals);
      continue;
    }

    const fields = models.get(name) ?? new Map<string, PrismaField>();
    for (const line of body.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('@@')) continue;
      const fm = /^([A-Za-z_][A-Za-z0-9_]*)\s+([A-Za-z_][A-Za-z0-9_]*(\[\]|\?)?)(.*)$/.exec(trimmed);
      if (!fm) continue;
      const fieldName = fm[1];
      const rawType = fm[2];
      const attrs = fm[4] ?? '';
      fields.set(fieldName, {
        type: rawType,
        isOptional: rawType.endsWith('?'),
        isList: rawType.endsWith('[]'),
        hasDefault: /@(default|updatedAt)\b/.test(attrs),
        isRelation: /@relation\b/.test(attrs),
      });
    }
    models.set(name, fields);
  }

  return { models, enums };
}

export function diffPrismaSchemas(
  oldRaw: string,
  newRaw: string,
  filePath: string
): { breakingChanges: OpenApiBreakingChange[]; addedEndpoints: string[] } {
  const oldSchema = parsePrismaSchema(oldRaw);
  const newSchema = parsePrismaSchema(newRaw);
  const breakingChanges: OpenApiBreakingChange[] = [];
  const addedEndpoints: string[] = [];

  for (const [modelName, oldFields] of oldSchema.models.entries()) {
    const newFields = newSchema.models.get(modelName);
    if (!newFields) {
      breakingChanges.push({
        file: filePath,
        ruleId: 'db-prisma-model-removed',
        severity: 'error',
        message: `Prisma model "${modelName}" was removed.`,
        suggestion: 'Ensure data is migrated and old application instances no longer query this table before dropping.',
      });
      continue;
    }

    for (const [fieldName, oldField] of oldFields.entries()) {
      const newField = newFields.get(fieldName);
      if (!newField) {
        breakingChanges.push({
          file: filePath,
          ruleId: 'db-prisma-field-removed',
          severity: 'error',
          message: `Prisma field "${modelName}.${fieldName}" was removed.`,
          suggestion: 'Use an expand-and-contract migration so running code does not fail during deploy.',
        });
        continue;
      }

      if (oldField.type !== newField.type) {
        breakingChanges.push({
          file: filePath,
          ruleId: 'db-prisma-field-type-changed',
          severity: 'error',
          message: `Prisma field "${modelName}.${fieldName}" changed type from "${oldField.type}" to "${newField.type}".`,
          suggestion: 'Add a new column and backfill before altering or removing the existing column.',
        });
      }
    }

    for (const [fieldName, newField] of newFields.entries()) {
      if (oldFields.has(fieldName)) continue;
      if (!newField.isOptional && !newField.isList && !newField.hasDefault && !newField.isRelation) {
        breakingChanges.push({
          file: filePath,
          ruleId: 'db-prisma-required-field-added',
          severity: 'error',
          message: `Required Prisma field "${modelName}.${fieldName}: ${newField.type}" was added without @default(...).`,
          suggestion: 'Make the column nullable (`?`) or add `@default(...)` so existing rows do not fail migration.',
        });
      }
    }
  }

  for (const modelName of newSchema.models.keys()) {
    if (!oldSchema.models.has(modelName)) {
      addedEndpoints.push(`Prisma model ${modelName}`);
    }
  }

  for (const [enumName, oldVals] of oldSchema.enums.entries()) {
    const newVals = newSchema.enums.get(enumName);
    if (!newVals) {
      breakingChanges.push({
        file: filePath,
        ruleId: 'db-prisma-enum-value-removed',
        severity: 'error',
        message: `Prisma enum "${enumName}" was removed.`,
        suggestion: 'Migrate rows off this enum before dropping it from the database.',
      });
      continue;
    }
    for (const val of oldVals) {
      if (!newVals.has(val)) {
        breakingChanges.push({
          file: filePath,
          ruleId: 'db-prisma-enum-value-removed',
          severity: 'error',
          message: `Prisma enum value "${enumName}.${val}" was removed.`,
          suggestion: 'Backfill existing rows using this enum value before removing it.',
        });
      }
    }
  }

  return { breakingChanges, addedEndpoints };
}

// ---------------------------------------------------------------------------
// SQL Migration / Schema Destructive-Change Analyzer
// ---------------------------------------------------------------------------

function stripSqlComments(raw: string): string {
  const noBlock = raw.replace(/\/\*[\s\S]*?\*\//g, '');
  return noBlock
    .split(/\r?\n/)
    .map((l) => l.replace(/--.*$/, ''))
    .join('\n');
}

export function analyzeSqlMigrationSafety(
  rawSql: string,
  filePath: string
): { breakingChanges: OpenApiBreakingChange[]; addedEndpoints: string[] } {
  const cleaned = stripSqlComments(rawSql);
  const statements = cleaned
    .split(';')
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter(Boolean);

  const breakingChanges: OpenApiBreakingChange[] = [];
  const addedEndpoints: string[] = [];

  for (const stmt of statements) {
    const createTable = /^CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([`"\[\]A-Za-z0-9_.]+)/i.exec(stmt);
    if (createTable) {
      addedEndpoints.push(`SQL TABLE ${createTable[1].replace(/[`"\[\]]/g, '')}`);
      continue;
    }

    const dropTable = /^DROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?([`"\[\]A-Za-z0-9_.]+)/i.exec(stmt);
    if (dropTable && !/\bTEMP(?:ORARY)?\b/i.test(stmt)) {
      breakingChanges.push({
        file: filePath,
        ruleId: 'db-sql-drop-table',
        severity: 'error',
        message: `Destructive SQL migration drops table "${dropTable[1].replace(/[`"\[\]]/g, '')}".`,
        suggestion: 'Verify zero live queries reference this table and take a backup before dropping.',
      });
      continue;
    }

    const truncate = /^TRUNCATE\s+(?:TABLE\s+)?([`"\[\]A-Za-z0-9_.]+)/i.exec(stmt);
    if (truncate) {
      breakingChanges.push({
        file: filePath,
        ruleId: 'db-sql-truncate-table',
        severity: 'error',
        message: `Destructive SQL migration truncates table "${truncate[1].replace(/[`"\[\]]/g, '')}".`,
        suggestion: 'Avoid TRUNCATE in automated production migrations.',
      });
      continue;
    }

    const alterTable = /^ALTER\s+TABLE\s+(?:ONLY\s+)?([`"\[\]A-Za-z0-9_.]+)\s+(.+)$/i.exec(stmt);
    if (alterTable) {
      const table = alterTable[1].replace(/[`"\[\]]/g, '');
      const action = alterTable[2];

      const dropCol = /\bDROP\s+(?:COLUMN\s+)?(?:IF\s+EXISTS\s+)?([`"\[\]A-Za-z0-9_]+)/i.exec(action);
      if (dropCol && !/\bDROP\s+(CONSTRAINT|INDEX|DEFAULT|NOT\s+NULL)\b/i.test(action)) {
        breakingChanges.push({
          file: filePath,
          ruleId: 'db-sql-drop-column',
          severity: 'error',
          message: `Destructive SQL migration drops column "${table}.${dropCol[1].replace(/[`"\[\]]/g, '')}".`,
          suggestion: 'Stop reading/writing the column in application code first (expand-and-contract deploy).',
        });
      }

      const alterType =
        /\b(?:ALTER\s+(?:COLUMN\s+)?([`"\[\]A-Za-z0-9_]+)\s+(?:SET\s+DATA\s+)?TYPE|MODIFY\s+(?:COLUMN\s+)?([`"\[\]A-Za-z0-9_]+))\b/i.exec(
          action
        );
      if (alterType) {
        const col = (alterType[1] ?? alterType[2] ?? '').replace(/[`"\[\]]/g, '');
        breakingChanges.push({
          file: filePath,
          ruleId: 'db-sql-alter-column-type',
          severity: 'warning',
          message: `SQL migration alters column type on "${table}.${col}", which may lock the table or truncate data.`,
          suggestion: 'Prefer adding a new column and backfilling for zero-downtime migrations.',
        });
      }

      const addCol = /\bADD\s+(?:COLUMN\s+)?(?:IF\s+NOT\s+EXISTS\s+)?([`"\[\]A-Za-z0-9_]+)\b/i.exec(action);
      if (
        addCol &&
        !/\bADD\s+(CONSTRAINT|PRIMARY|FOREIGN|UNIQUE|INDEX|KEY|CHECK)\b/i.test(action) &&
        /\bNOT\s+NULL\b/i.test(action) &&
        !/\bDEFAULT\b/i.test(action)
      ) {
        breakingChanges.push({
          file: filePath,
          ruleId: 'db-sql-add-not-null-no-default',
          severity: 'error',
          message: `SQL migration adds NOT NULL column "${table}.${addCol[1].replace(/[`"\[\]]/g, '')}" without a DEFAULT value.`,
          suggestion: 'Provide a DEFAULT value or add as nullable, backfill existing rows, then enforce NOT NULL.',
        });
      }

      if (/\bRENAME\s+(?:COLUMN|TO)\b/i.test(action)) {
        breakingChanges.push({
          file: filePath,
          ruleId: 'db-sql-rename-object',
          severity: 'warning',
          message: `SQL migration renames a table or column on "${table}", breaking rolling deployments.`,
          suggestion: 'Use expand-and-contract (dual-write new name) instead of in-place RENAME.',
        });
      }
    }
  }

  return { breakingChanges, addedEndpoints };
}
