import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  analyzeOpenApiBreakingChanges,
  analyzeSqlMigrationSafety,
  diffGraphQlSchemas,
  diffPrismaSchemas,
  diffProtoSchemas,
  loadAuditHistory,
  recordAuditSnapshot,
} from '../src/index.js';

const execFileAsync = promisify(execFile);

test('diffGraphQlSchemas catches removed types, fields, args, enum values, type changes, and newly required args/inputs', () => {
  const oldSchema = `
    """User status enum"""
    enum Status {
      ACTIVE
      PENDING
      ARCHIVED
    }

    type LegacyType {
      id: ID!
    }

    input CreateUserInput {
      email: String!
      nickname: String
    }

    type Query {
      user(id: ID!, includeDeleted: Boolean = false): User
      users: [User!]!
    }

    type User {
      id: ID!
      email: String!
      age: Int
    }
  `;

  const newSchema = `
    enum Status {
      ACTIVE
      PENDING
    }

    input CreateUserInput {
      email: String!
      nickname: String
      tenantId: ID!
      role: String = "member"
    }

    type Query {
      user(id: ID!, locale: String!, tag: String = "v1"): User
      users: [User!]!
      orders: [String!]!
    }

    type User {
      id: ID!
      age: String
    }
  `;

  const res = diffGraphQlSchemas(oldSchema, newSchema, 'schema.graphql');
  const rules = new Set(res.breakingChanges.map((b) => b.ruleId));

  assert.ok(rules.has('graphql-type-removed'));
  assert.ok(rules.has('graphql-enum-value-removed'));
  assert.ok(rules.has('graphql-field-removed'));
  assert.ok(rules.has('graphql-field-type-changed'));
  assert.ok(rules.has('graphql-arg-removed'));
  assert.ok(rules.has('graphql-required-arg-added'));
  assert.ok(rules.has('graphql-input-required-field-added'));

  // Defaulted args/inputs should NOT be flagged
  assert.ok(!res.breakingChanges.some((b) => b.message.includes('"tag"')));
  assert.ok(!res.breakingChanges.some((b) => b.message.includes('"role"')));

  assert.deepEqual(res.addedEndpoints, ['GraphQL Query.orders']);
});

test('diffProtoSchemas catches removed services/RPCs/fields, signature changes, renumbered tags, type changes, and enum drift', () => {
  const oldProto = `
    syntax = "proto3";
    package orders.v1;

    enum OrderStatus {
      ORDER_STATUS_UNSPECIFIED = 0;
      ORDER_STATUS_OPEN = 1;
      ORDER_STATUS_CLOSED = 2;
    }

    message LegacyPayload {
      string id = 1;
    }

    message GetOrderRequest {
      string order_id = 1;
      int32 region_id = 2;
      string legacy_note = 3;
    }

    message GetOrderResponse {
      string order_id = 1;
    }

    service LegacyService {
      rpc Ping (GetOrderRequest) returns (GetOrderResponse);
    }

    service OrderService {
      rpc GetOrder (GetOrderRequest) returns (GetOrderResponse);
      rpc DeleteOrder (GetOrderRequest) returns (GetOrderResponse);
    }
  `;

  const newProto = `
    syntax = "proto3";
    package orders.v1;

    enum OrderStatus {
      ORDER_STATUS_UNSPECIFIED = 0;
      ORDER_STATUS_OPEN = 5;
    }

    message GetOrderRequest {
      string order_id = 10;
      int64 region_id = 2;
    }

    message GetOrderResponse {
      string order_id = 1;
    }

    service OrderService {
      rpc GetOrder (stream GetOrderRequest) returns (GetOrderResponse);
      rpc ListOrders (GetOrderRequest) returns (GetOrderResponse);
    }
  `;

  const res = diffProtoSchemas(oldProto, newProto, 'proto/orders.proto');
  const rules = new Set(res.breakingChanges.map((b) => b.ruleId));

  assert.ok(rules.has('proto-service-removed'));
  assert.ok(rules.has('proto-rpc-removed'));
  assert.ok(rules.has('proto-rpc-signature-changed'));
  assert.ok(rules.has('proto-message-removed'));
  assert.ok(rules.has('proto-field-removed'));
  assert.ok(rules.has('proto-field-number-changed'));
  assert.ok(rules.has('proto-field-type-changed'));
  assert.ok(rules.has('proto-enum-value-removed'));

  assert.deepEqual(res.addedEndpoints, ['gRPC OrderService.ListOrders']);
});

test('analyzeOpenApiBreakingChanges scans modified GraphQL and Protobuf contracts against git HEAD', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'archpilot-contract-git-'));
  try {
    await mkdir(path.join(dir, 'api'), { recursive: true });
    await writeFile(
      path.join(dir, 'api/schema.graphql'),
      'type Query {\n  health: String!\n  version: String!\n}\n',
      'utf8'
    );
    await writeFile(
      path.join(dir, 'api/service.proto'),
      'syntax = "proto3";\nmessage Ping { string id = 1; }\n',
      'utf8'
    );

    await execFileAsync('git', ['init'], { cwd: dir });
    await execFileAsync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
    await execFileAsync('git', ['config', 'user.name', 'Test User'], { cwd: dir });
    await execFileAsync('git', ['add', '.'], { cwd: dir });
    await execFileAsync('git', ['commit', '-m', 'init'], { cwd: dir });

    // Introduce breaking changes in both contracts
    await writeFile(
      path.join(dir, 'api/schema.graphql'),
      'type Query {\n  health: String!\n}\n',
      'utf8'
    );
    await writeFile(
      path.join(dir, 'api/service.proto'),
      'syntax = "proto3";\nmessage Ping { string id = 2; }\n',
      'utf8'
    );

    const report = await analyzeOpenApiBreakingChanges(dir);
    assert.equal(report.specsChecked, 2);
    assert.deepEqual(report.specsByKind, { openapi: 0, graphql: 1, protobuf: 1, database: 0 });
    assert.ok(report.breakingChanges.some((b) => b.ruleId === 'graphql-field-removed'));
    assert.ok(report.breakingChanges.some((b) => b.ruleId === 'proto-field-number-changed'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('diffPrismaSchemas catches removed models/fields/enums, type changes, and required fields without defaults', () => {
  const oldPrisma = `
    enum Role {
      USER
      ADMIN
      LEGACY
    }

    model LegacyAudit {
      id Int @id
    }

    model User {
      id Int @id @default(autoincrement())
      email String
      age Int?
    }
  `;

  const newPrisma = `
    enum Role {
      USER
      ADMIN
    }

    model User {
      id Int @id @default(autoincrement())
      age String?
      tenantId String
      nickname String?
      createdAt DateTime @default(now())
    }

    model Organization {
      id Int @id
    }
  `;

  const res = diffPrismaSchemas(oldPrisma, newPrisma, 'prisma/schema.prisma');
  const rules = new Set(res.breakingChanges.map((b) => b.ruleId));

  assert.ok(rules.has('db-prisma-model-removed'));
  assert.ok(rules.has('db-prisma-field-removed'));
  assert.ok(rules.has('db-prisma-field-type-changed'));
  assert.ok(rules.has('db-prisma-required-field-added'));
  assert.ok(rules.has('db-prisma-enum-value-removed'));
  assert.ok(!res.breakingChanges.some((b) => b.message.includes('nickname')));
  assert.ok(!res.breakingChanges.some((b) => b.message.includes('createdAt')));
  assert.deepEqual(res.addedEndpoints, ['Prisma model Organization']);
});

test('analyzeSqlMigrationSafety catches destructive DDL in SQL migrations', () => {
  const sql = `
    -- V2026__breaking_migration.sql
    CREATE TABLE invoices (id SERIAL PRIMARY KEY);
    DROP TABLE legacy_logs;
    TRUNCATE TABLE sessions;
    ALTER TABLE users DROP COLUMN middle_name;
    ALTER TABLE users ALTER COLUMN age TYPE SMALLINT;
    ALTER TABLE users ADD COLUMN tenant_id VARCHAR(64) NOT NULL;
    ALTER TABLE users ADD COLUMN safe_col VARCHAR(64) NOT NULL DEFAULT 'default';
    ALTER TABLE users RENAME COLUMN bio TO summary;
  `;

  const res = analyzeSqlMigrationSafety(sql, 'migrations/V2026__breaking.sql');
  const rules = new Set(res.breakingChanges.map((b) => b.ruleId));

  assert.ok(rules.has('db-sql-drop-table'));
  assert.ok(rules.has('db-sql-truncate-table'));
  assert.ok(rules.has('db-sql-drop-column'));
  assert.ok(rules.has('db-sql-alter-column-type'));
  assert.ok(rules.has('db-sql-add-not-null-no-default'));
  assert.ok(rules.has('db-sql-rename-object'));
  assert.ok(!res.breakingChanges.some((b) => b.message.includes('safe_col')));
  assert.deepEqual(res.addedEndpoints, ['SQL TABLE invoices']);
});

test('recordAuditSnapshot and loadAuditHistory track score and AI cost trends over time', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'archpilot-history-'));
  try {
    await writeFile(path.join(dir, 'AGENTS.md'), '# Guide\nRun `npm test`.\n', 'utf8');
    await writeFile(path.join(dir, 'package.json'), JSON.stringify({ name: 'hist-demo', scripts: { test: 'echo ok' } }), 'utf8');
    await writeFile(path.join(dir, '.gitignore'), 'node_modules\n', 'utf8');
    await mkdir(path.join(dir, 'src'), { recursive: true });
    await writeFile(path.join(dir, 'src/app.ts'), 'export const x = 1;\n', 'utf8');

    const empty = await loadAuditHistory(dir);
    assert.equal(empty.entries.length, 0);

    const first = await recordAuditSnapshot(dir);
    assert.equal(first.entries.length, 1);
    assert.ok((first.latest?.score ?? 0) >= 80);

    // Introduce an issue so the second snapshot has a distinct score
    await writeFile(path.join(dir, 'src/app.ts'), 'export const bad = (s: string) => eval(s);\n', 'utf8');
    const second = await recordAuditSnapshot(dir);
    assert.equal(second.entries.length, 2);
    assert.ok(second.scoreDelta < 0);
    assert.ok(second.findingsDelta > 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('compares compact and deleted contracts across Git refs in a clean checkout', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'archpilot-contract-refs-'));
  const git = (...args: string[]) => execFileAsync('git', args, { cwd: dir });
  const openApi = (paths: Record<string, unknown>) => JSON.stringify({ openapi: '3.0.0', paths });
  try {
    await git('init');
    await git('config', 'user.email', 'test@example.com');
    await git('config', 'user.name', 'Test User');
    await mkdir(path.join(dir, 'api'));
    await writeFile(path.join(dir, 'api/openapi.json'), openApi({ '/users': { get: {} } }));
    await writeFile(path.join(dir, 'api/removed.graphql'), 'type Query { health: String }');
    await git('add', '.');
    await git('commit', '-m', 'Add contracts');
    await writeFile(path.join(dir, 'api/openapi.json'), openApi({}));
    await rm(path.join(dir, 'api/removed.graphql'));
    await git('add', '-A');
    await git('commit', '-m', 'Change contracts');

    const report = await analyzeOpenApiBreakingChanges(path.join(dir, 'api'), {
      baseRef: 'HEAD^', headRef: 'HEAD',
    });
    assert.equal(report.specsChecked, 2);
    assert.deepEqual(report.breakingChanges.map((change) => change.ruleId), [
      'openapi-path-removed', 'contract-removed',
    ]);
    assert.equal((await analyzeOpenApiBreakingChanges(dir)).breakingChanges.length, 2);
    await assert.rejects(
      analyzeOpenApiBreakingChanges(dir, { baseRef: 'missing-ref' }),
      /Unknown contract base ref/,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
