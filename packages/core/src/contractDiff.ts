import type { Severity } from './types.js';

export type ContractBreakingRuleId =
  | 'contract-removed'
  | 'openapi-path-removed'
  | 'openapi-method-removed'
  | 'openapi-success-response-removed'
  | 'openapi-schema-removed'
  | 'openapi-schema-property-removed'
  | 'openapi-schema-required-added'
  | 'graphql-type-removed'
  | 'graphql-field-removed'
  | 'graphql-field-type-changed'
  | 'graphql-enum-value-removed'
  | 'graphql-required-arg-added'
  | 'graphql-arg-removed'
  | 'graphql-input-required-field-added'
  | 'proto-service-removed'
  | 'proto-rpc-removed'
  | 'proto-rpc-signature-changed'
  | 'proto-message-removed'
  | 'proto-field-removed'
  | 'proto-field-number-changed'
  | 'proto-field-type-changed'
  | 'proto-enum-value-removed'
  | 'db-prisma-model-removed'
  | 'db-prisma-field-removed'
  | 'db-prisma-field-type-changed'
  | 'db-prisma-required-field-added'
  | 'db-prisma-enum-value-removed'
  | 'db-sql-drop-table'
  | 'db-sql-drop-column'
  | 'db-sql-truncate-table'
  | 'db-sql-alter-column-type'
  | 'db-sql-add-not-null-no-default'
  | 'db-sql-rename-object';

export interface OpenApiBreakingChange {
  file: string;
  ruleId: ContractBreakingRuleId;
  severity: Severity;
  message: string;
  suggestion: string;
}

// ---------------------------------------------------------------------------
// GraphQL Schema Breaking-Change Diff
// ---------------------------------------------------------------------------

interface GqlArg {
  type: string;
  hasDefault: boolean;
}

interface GqlField {
  type: string;
  hasDefault: boolean;
  args: Map<string, GqlArg>;
}

interface GqlTypeDef {
  kind: 'type' | 'interface' | 'input';
  fields: Map<string, GqlField>;
}

interface ParsedGraphQl {
  types: Map<string, GqlTypeDef>;
  enums: Map<string, Set<string>>;
}

function stripGraphQlComments(raw: string): string {
  // Remove triple-quoted block strings (descriptions) and single-line # comments
  const noBlocks = raw.replace(/"""[\s\S]*?"""/g, '');
  return noBlocks
    .split(/\r?\n/)
    .map((line) => line.replace(/#.*$/, ''))
    .join('\n');
}

export function extractBraceBlock(src: string, openBraceIdx: number): { body: string; endIdx: number } {
  let depth = 0;
  let i = openBraceIdx;
  for (; i < src.length; i++) {
    if (src[i] === '{') depth += 1;
    else if (src[i] === '}') {
      depth -= 1;
      if (depth === 0) {
        return { body: src.slice(openBraceIdx + 1, i), endIdx: i };
      }
    }
  }
  return { body: src.slice(openBraceIdx + 1), endIdx: src.length - 1 };
}

function parseGraphQlArgs(rawArgs: string): Map<string, GqlArg> {
  const args = new Map<string, GqlArg>();
  // Split top-level args by comma or newline (respecting brackets)
  const parts: string[] = [];
  let current = '';
  let bracketDepth = 0;
  for (let i = 0; i < rawArgs.length; i++) {
    const ch = rawArgs[i];
    if (ch === '[' || ch === '{' || ch === '(') bracketDepth += 1;
    else if (ch === ']' || ch === '}' || ch === ')') bracketDepth = Math.max(0, bracketDepth - 1);
    if ((ch === ',' || ch === '\n') && bracketDepth === 0) {
      if (current.trim()) parts.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  if (current.trim()) parts.push(current.trim());

  for (const part of parts) {
    const m = /^([A-Za-z_][A-Za-z0-9_]*)\s*:\s*([^=@]+?)(?:\s*=\s*([^@]+))?(?:\s*@.*)?$/.exec(part);
    if (!m) continue;
    args.set(m[1], {
      type: m[2].replace(/\s+/g, ''),
      hasDefault: Boolean(m[3] && m[3].trim().length > 0),
    });
  }
  return args;
}

function parseGraphQlSchema(raw: string): ParsedGraphQl {
  const src = stripGraphQlComments(raw);
  const types = new Map<string, GqlTypeDef>();
  const enums = new Map<string, Set<string>>();

  const defRe = /\b(?:extend\s+)?(type|interface|input|enum)\s+([A-Za-z_][A-Za-z0-9_]*)[^{]*\{/g;
  let m: RegExpExecArray | null;
  while ((m = defRe.exec(src)) !== null) {
    const kind = m[1] as 'type' | 'interface' | 'input' | 'enum';
    const name = m[2];
    const openBraceIdx = m.index + m[0].length - 1;
    const { body, endIdx } = extractBraceBlock(src, openBraceIdx);
    defRe.lastIndex = endIdx + 1;

    if (kind === 'enum') {
      const existing = enums.get(name) ?? new Set<string>();
      for (const line of body.split(/\r?\n/)) {
        const val = line.trim().split(/[\s@]/)[0];
        if (val && /^[A-Za-z_][A-Za-z0-9_]*$/.test(val)) {
          existing.add(val);
        }
      }
      enums.set(name, existing);
      continue;
    }

    const existing = types.get(name) ?? { kind, fields: new Map<string, GqlField>() };
    // Normalize multi-line argument lists so each field can be matched reliably
    const fieldRe =
      /([A-Za-z_][A-Za-z0-9_]*)\s*(?:\(([\s\S]*?)\))?\s*:\s*([[\]A-Za-z0-9_!]+)(?:\s*=\s*([^\n@]+))?/g;
    let fm: RegExpExecArray | null;
    while ((fm = fieldRe.exec(body)) !== null) {
      const fieldName = fm[1];
      const rawArgs = fm[2] ?? '';
      const returnType = fm[3].replace(/\s+/g, '');
      const hasDefault = Boolean(fm[4] && fm[4].trim().length > 0);
      existing.fields.set(fieldName, {
        type: returnType,
        hasDefault,
        args: rawArgs ? parseGraphQlArgs(rawArgs) : new Map(),
      });
    }
    types.set(name, existing);
  }

  return { types, enums };
}

export function diffGraphQlSchemas(
  oldRaw: string,
  newRaw: string,
  filePath: string
): { breakingChanges: OpenApiBreakingChange[]; addedEndpoints: string[] } {
  const oldSchema = parseGraphQlSchema(oldRaw);
  const newSchema = parseGraphQlSchema(newRaw);
  const breakingChanges: OpenApiBreakingChange[] = [];
  const addedEndpoints: string[] = [];

  for (const [typeName, oldDef] of oldSchema.types.entries()) {
    const newDef = newSchema.types.get(typeName);
    if (!newDef) {
      breakingChanges.push({
        file: filePath,
        ruleId: 'graphql-type-removed',
        severity: 'error',
        message: `GraphQL ${oldDef.kind} "${typeName}" was removed.`,
        suggestion: 'Deprecate fields instead of removing GraphQL types that existing clients query.',
      });
      continue;
    }

    for (const [fieldName, oldField] of oldDef.fields.entries()) {
      const newField = newDef.fields.get(fieldName);
      if (!newField) {
        breakingChanges.push({
          file: filePath,
          ruleId: 'graphql-field-removed',
          severity: 'error',
          message: `GraphQL field "${typeName}.${fieldName}" was removed.`,
          suggestion: 'Use `@deprecated(reason: "...")` before removing fields from a GraphQL schema.',
        });
        continue;
      }

      if (oldField.type !== newField.type) {
        breakingChanges.push({
          file: filePath,
          ruleId: 'graphql-field-type-changed',
          severity: 'error',
          message: `GraphQL field "${typeName}.${fieldName}" changed type from "${oldField.type}" to "${newField.type}".`,
          suggestion: 'Add a new field instead of changing the type of an existing GraphQL field.',
        });
      }

      for (const [argName, oldArg] of oldField.args.entries()) {
        const newArg = newField.args.get(argName);
        if (!newArg) {
          breakingChanges.push({
            file: filePath,
            ruleId: 'graphql-arg-removed',
            severity: 'error',
            message: `GraphQL argument "${argName}" was removed from "${typeName}.${fieldName}".`,
            suggestion: 'Keep legacy arguments optional while migrating callers.',
          });
        } else if (oldArg.type !== newArg.type) {
          breakingChanges.push({
            file: filePath,
            ruleId: 'graphql-field-type-changed',
            severity: 'error',
            message: `GraphQL argument "${argName}" on "${typeName}.${fieldName}" changed type from "${oldArg.type}" to "${newArg.type}".`,
            suggestion: 'Preserve argument types or introduce a new optional argument.',
          });
        }
      }

      for (const [argName, newArg] of newField.args.entries()) {
        const oldArg = oldField.args.get(argName);
        const isNowRequired = newArg.type.endsWith('!') && !newArg.hasDefault;
        const wasRequired = Boolean(oldArg && oldArg.type.endsWith('!') && !oldArg.hasDefault);
        if (isNowRequired && !wasRequired) {
          breakingChanges.push({
            file: filePath,
            ruleId: 'graphql-required-arg-added',
            severity: 'error',
            message: `New required GraphQL argument "${argName}: ${newArg.type}" was added to "${typeName}.${fieldName}".`,
            suggestion: 'Make the new argument nullable or supply a default value to stay backward compatible.',
          });
        }
      }
    }

    if (oldDef.kind === 'input') {
      for (const [fieldName, newField] of newDef.fields.entries()) {
        if (!oldDef.fields.has(fieldName) && newField.type.endsWith('!') && !newField.hasDefault) {
          breakingChanges.push({
            file: filePath,
            ruleId: 'graphql-input-required-field-added',
            severity: 'error',
            message: `New required field "${fieldName}: ${newField.type}" was added to GraphQL input "${typeName}".`,
            suggestion: 'Make new input fields optional or provide a default value.',
          });
        }
      }
    }
  }

  for (const [enumName, oldVals] of oldSchema.enums.entries()) {
    const newVals = newSchema.enums.get(enumName);
    if (!newVals) {
      breakingChanges.push({
        file: filePath,
        ruleId: 'graphql-type-removed',
        severity: 'error',
        message: `GraphQL enum "${enumName}" was removed.`,
        suggestion: 'Retain the enum or deprecate its values to avoid breaking existing queries.',
      });
      continue;
    }
    for (const val of oldVals) {
      if (!newVals.has(val)) {
        breakingChanges.push({
          file: filePath,
          ruleId: 'graphql-enum-value-removed',
          severity: 'error',
          message: `GraphQL enum value "${enumName}.${val}" was removed.`,
          suggestion: 'Mark the enum value `@deprecated` instead of removing it.',
        });
      }
    }
  }

  // Track additive root operations (Query / Mutation / Subscription)
  for (const rootType of ['Query', 'Mutation', 'Subscription']) {
    const newRoot = newSchema.types.get(rootType);
    if (!newRoot) continue;
    const oldRoot = oldSchema.types.get(rootType);
    for (const fieldName of newRoot.fields.keys()) {
      if (!oldRoot || !oldRoot.fields.has(fieldName)) {
        addedEndpoints.push(`GraphQL ${rootType}.${fieldName}`);
      }
    }
  }

  return { breakingChanges, addedEndpoints };
}

// ---------------------------------------------------------------------------
// Protobuf / gRPC Breaking-Change Diff
// ---------------------------------------------------------------------------

interface ProtoRpc {
  request: string;
  response: string;
}

interface ProtoField {
  name: string;
  type: string;
  number: number;
}

interface ParsedProto {
  services: Map<string, Map<string, ProtoRpc>>;
  messages: Map<string, Map<string, ProtoField>>;
  enums: Map<string, Map<string, number>>;
}

function stripProtoComments(raw: string): string {
  const noBlock = raw.replace(/\/\*[\s\S]*?\*\//g, '');
  return noBlock
    .split(/\r?\n/)
    .map((l) => l.replace(/\/\/.*$/, ''))
    .join('\n');
}

function parseProtoSchema(raw: string): ParsedProto {
  const src = stripProtoComments(raw);
  const services = new Map<string, Map<string, ProtoRpc>>();
  const messages = new Map<string, Map<string, ProtoField>>();
  const enums = new Map<string, Map<string, number>>();

  // Parse services & RPCs
  const svcRe = /\bservice\s+([A-Za-z_][A-Za-z0-9_]*)\s*\{/g;
  let sm: RegExpExecArray | null;
  while ((sm = svcRe.exec(src)) !== null) {
    const svcName = sm[1];
    const openIdx = sm.index + sm[0].length - 1;
    const { body, endIdx } = extractBraceBlock(src, openIdx);
    svcRe.lastIndex = endIdx + 1;

    const rpcs = services.get(svcName) ?? new Map<string, ProtoRpc>();
    const rpcRe =
      /\brpc\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(\s*([^)]+?)\s*\)\s*returns\s*\(\s*([^)]+?)\s*\)/g;
    let rm: RegExpExecArray | null;
    while ((rm = rpcRe.exec(body)) !== null) {
      rpcs.set(rm[1], {
        request: rm[2].replace(/\s+/g, ' ').trim(),
        response: rm[3].replace(/\s+/g, ' ').trim(),
      });
    }
    services.set(svcName, rpcs);
  }

  // Parse messages (including nested messages as Parent.Child)
  function parseMessageBody(prefix: string, body: string): void {
    const fields = messages.get(prefix) ?? new Map<string, ProtoField>();
    let idx = 0;
    while (idx < body.length) {
      // Skip nested message / enum / oneof blocks and recurse on nested message/enum
      const rest = body.slice(idx);
      const nestedMsg = /^\s*message\s+([A-Za-z_][A-Za-z0-9_]*)\s*\{/.exec(rest);
      if (nestedMsg) {
        const open = idx + nestedMsg[0].length - 1;
        const block = extractBraceBlock(body, open);
        parseMessageBody(`${prefix}.${nestedMsg[1]}`, block.body);
        idx = block.endIdx + 1;
        continue;
      }
      const nestedEnum = /^\s*enum\s+([A-Za-z_][A-Za-z0-9_]*)\s*\{/.exec(rest);
      if (nestedEnum) {
        const open = idx + nestedEnum[0].length - 1;
        const block = extractBraceBlock(body, open);
        parseEnumBody(`${prefix}.${nestedEnum[1]}`, block.body);
        idx = block.endIdx + 1;
        continue;
      }
      const oneofMatch = /^\s*oneof\s+[A-Za-z_][A-Za-z0-9_]*\s*\{/.exec(rest);
      if (oneofMatch) {
        const open = idx + oneofMatch[0].length - 1;
        const block = extractBraceBlock(body, open);
        // Extract fields inside oneof as regular message fields
        extractSimpleFields(block.body, fields);
        idx = block.endIdx + 1;
        continue;
      }

      const semi = body.indexOf(';', idx);
      if (semi === -1) break;
      const stmt = body.slice(idx, semi).trim();
      idx = semi + 1;
      if (!stmt || /^(reserved|option|extensions)\b/.test(stmt)) continue;
      extractSingleProtoField(stmt, fields);
    }
    messages.set(prefix, fields);
  }

  function extractSingleProtoField(stmt: string, fields: Map<string, ProtoField>): void {
    const cleaned = stmt.replace(/\[[\s\S]*\]$/, '').trim();
    const mapMatch = /^map\s*<\s*([^,>]+)\s*,\s*([^>]+)\s*>\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(\d+)$/.exec(
      cleaned
    );
    if (mapMatch) {
      fields.set(mapMatch[3], {
        name: mapMatch[3],
        type: `map<${mapMatch[1].trim()},${mapMatch[2].trim()}>`,
        number: Number(mapMatch[4]),
      });
      return;
    }
    const fieldMatch =
      /^(?:(repeated|optional|required)\s+)?([A-Za-z0-9_.]+)\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(\d+)$/.exec(
        cleaned
      );
    if (fieldMatch) {
      const qualifier = fieldMatch[1] === 'repeated' ? 'repeated ' : '';
      fields.set(fieldMatch[3], {
        name: fieldMatch[3],
        type: `${qualifier}${fieldMatch[2]}`,
        number: Number(fieldMatch[4]),
      });
    }
  }

  function extractSimpleFields(blockBody: string, fields: Map<string, ProtoField>): void {
    for (const stmt of blockBody.split(';')) {
      const trimmed = stmt.trim();
      if (trimmed) extractSingleProtoField(trimmed, fields);
    }
  }

  function parseEnumBody(enumName: string, body: string): void {
    const vals = enums.get(enumName) ?? new Map<string, number>();
    for (const stmt of body.split(';')) {
      const trimmed = stmt.trim();
      if (!trimmed || /^(option|reserved)\b/.test(trimmed)) continue;
      const cleaned = trimmed.replace(/\[[\s\S]*\]$/, '').trim();
      const m = /^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(-?\d+)$/.exec(cleaned);
      if (m) vals.set(m[1], Number(m[2]));
    }
    enums.set(enumName, vals);
  }

  // Top-level messages and enums
  let cursor = 0;
  while (cursor < src.length) {
    const rest = src.slice(cursor);
    const msgMatch = /\bmessage\s+([A-Za-z_][A-Za-z0-9_]*)\s*\{/.exec(rest);
    const enumMatch = /\benum\s+([A-Za-z_][A-Za-z0-9_]*)\s*\{/.exec(rest);

    const next =
      msgMatch && enumMatch
        ? msgMatch.index < enumMatch.index
          ? { kind: 'message' as const, match: msgMatch }
          : { kind: 'enum' as const, match: enumMatch }
        : msgMatch
          ? { kind: 'message' as const, match: msgMatch }
          : enumMatch
            ? { kind: 'enum' as const, match: enumMatch }
            : undefined;

    if (!next) break;
    const openIdx = cursor + next.match.index + next.match[0].length - 1;
    const block = extractBraceBlock(src, openIdx);
    if (next.kind === 'message') {
      parseMessageBody(next.match[1], block.body);
    } else {
      parseEnumBody(next.match[1], block.body);
    }
    cursor = block.endIdx + 1;
  }

  return { services, messages, enums };
}

export function diffProtoSchemas(
  oldRaw: string,
  newRaw: string,
  filePath: string
): { breakingChanges: OpenApiBreakingChange[]; addedEndpoints: string[] } {
  const oldProto = parseProtoSchema(oldRaw);
  const newProto = parseProtoSchema(newRaw);
  const breakingChanges: OpenApiBreakingChange[] = [];
  const addedEndpoints: string[] = [];

  for (const [svcName, oldRpcs] of oldProto.services.entries()) {
    const newRpcs = newProto.services.get(svcName);
    if (!newRpcs) {
      breakingChanges.push({
        file: filePath,
        ruleId: 'proto-service-removed',
        severity: 'error',
        message: `gRPC service "${svcName}" was removed.`,
        suggestion: 'Keep legacy gRPC services or introduce a versioned package (e.g. v2).',
      });
      continue;
    }

    for (const [rpcName, oldRpc] of oldRpcs.entries()) {
      const newRpc = newRpcs.get(rpcName);
      if (!newRpc) {
        breakingChanges.push({
          file: filePath,
          ruleId: 'proto-rpc-removed',
          severity: 'error',
          message: `gRPC method "${svcName}.${rpcName}" was removed.`,
          suggestion: 'Deprecate the RPC with `option deprecated = true;` before removing it.',
        });
      } else if (oldRpc.request !== newRpc.request || oldRpc.response !== newRpc.response) {
        breakingChanges.push({
          file: filePath,
          ruleId: 'proto-rpc-signature-changed',
          severity: 'error',
          message: `gRPC method "${svcName}.${rpcName}" changed signature from (${oldRpc.request}) -> (${oldRpc.response}) to (${newRpc.request}) -> (${newRpc.response}).`,
          suggestion: 'Add a new RPC method instead of altering an existing gRPC request/response signature.',
        });
      }
    }
  }

  for (const [svcName, newRpcs] of newProto.services.entries()) {
    const oldRpcs = oldProto.services.get(svcName);
    for (const rpcName of newRpcs.keys()) {
      if (!oldRpcs || !oldRpcs.has(rpcName)) {
        addedEndpoints.push(`gRPC ${svcName}.${rpcName}`);
      }
    }
  }

  for (const [msgName, oldFields] of oldProto.messages.entries()) {
    const newFields = newProto.messages.get(msgName);
    if (!newFields) {
      breakingChanges.push({
        file: filePath,
        ruleId: 'proto-message-removed',
        severity: 'error',
        message: `Protobuf message "${msgName}" was removed.`,
        suggestion: 'Retain the message or version the proto package to avoid breaking wire compatibility.',
      });
      continue;
    }

    for (const [fieldName, oldField] of oldFields.entries()) {
      const newField = newFields.get(fieldName);
      if (!newField) {
        breakingChanges.push({
          file: filePath,
          ruleId: 'proto-field-removed',
          severity: 'error',
          message: `Protobuf field "${msgName}.${fieldName}" (tag ${oldField.number}) was removed.`,
          suggestion: 'Reserve the tag number (`reserved ' + oldField.number + ';`) and deprecate before removing.',
        });
        continue;
      }

      if (oldField.number !== newField.number) {
        breakingChanges.push({
          file: filePath,
          ruleId: 'proto-field-number-changed',
          severity: 'error',
          message: `Protobuf field "${msgName}.${fieldName}" changed wire tag from ${oldField.number} to ${newField.number}.`,
          suggestion: 'Never renumber existing Protobuf fields; tag numbers define the binary wire format.',
        });
      }

      if (oldField.type !== newField.type) {
        breakingChanges.push({
          file: filePath,
          ruleId: 'proto-field-type-changed',
          severity: 'error',
          message: `Protobuf field "${msgName}.${fieldName}" changed type from "${oldField.type}" to "${newField.type}".`,
          suggestion: 'Add a new field with a new tag number instead of changing an existing field type.',
        });
      }
    }
  }

  for (const [enumName, oldVals] of oldProto.enums.entries()) {
    const newVals = newProto.enums.get(enumName);
    if (!newVals) {
      breakingChanges.push({
        file: filePath,
        ruleId: 'proto-enum-value-removed',
        severity: 'error',
        message: `Protobuf enum "${enumName}" was removed.`,
        suggestion: 'Retain existing Protobuf enums for wire compatibility.',
      });
      continue;
    }
    for (const [valName, oldNum] of oldVals.entries()) {
      const newNum = newVals.get(valName);
      if (newNum === undefined) {
        breakingChanges.push({
          file: filePath,
          ruleId: 'proto-enum-value-removed',
          severity: 'error',
          message: `Protobuf enum value "${enumName}.${valName}" (= ${oldNum}) was removed.`,
          suggestion: 'Mark the enum value deprecated or reserve its number.',
        });
      } else if (newNum !== oldNum) {
        breakingChanges.push({
          file: filePath,
          ruleId: 'proto-enum-value-removed',
          severity: 'error',
          message: `Protobuf enum value "${enumName}.${valName}" changed number from ${oldNum} to ${newNum}.`,
          suggestion: 'Never renumber existing Protobuf enum values.',
        });
      }
    }
  }

  return { breakingChanges, addedEndpoints };
}
