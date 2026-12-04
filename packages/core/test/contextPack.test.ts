import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  analyzeEnvDrift,
  auditRepository,
  buildFileImpactIndex,
  buildMinimalContextPack,
  buildWorkspaceRollup,
} from '../src/index.js';

test('buildMinimalContextPack bundles target source, dependency signatures, dependents, and boundary rules with token savings', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'archpilot-ctxpack-'));
  try {
    await mkdir(path.join(dir, 'src/domain'), { recursive: true });
    await mkdir(path.join(dir, 'src/ui'), { recursive: true });
    await mkdir(path.join(dir, 'src/unrelated'), { recursive: true });

    await writeFile(
      path.join(dir, 'archpilot.json'),
      JSON.stringify({
        boundaries: [
          {
            name: 'domain-pure',
            from: 'src/domain/**',
            disallow: ['src/ui/**'],
            message: 'Domain must not import UI components',
          },
        ],
      }),
      'utf8'
    );
    await writeFile(
      path.join(dir, 'src/domain/types.ts'),
      'export interface Order { id: string; total: number; }\nexport function formatMoney(n: number): string { return "$" + n; }\nconst privateHelper = () => "should not be in preview";\n',
      'utf8'
    );
    await writeFile(
      path.join(dir, 'src/domain/service.ts'),
      'import { formatMoney, type Order } from "./types";\nexport function summarizeOrder(o: Order): string { return formatMoney(o.total); }\n',
      'utf8'
    );
    await writeFile(
      path.join(dir, 'src/ui/OrderCard.ts'),
      'import { summarizeOrder } from "../domain/service";\nexport const render = () => summarizeOrder({ id: "1", total: 99 });\n',
      'utf8'
    );
    // Large unrelated file to demonstrate token savings
    await writeFile(
      path.join(dir, 'src/unrelated/huge.ts'),
      'export const big = "' + 'x'.repeat(20_000) + '";\n',
      'utf8'
    );

    const pack = await buildMinimalContextPack(dir, 'src/domain/service.ts');
    assert.equal(pack.targetFile, 'src/domain/service.ts');
    assert.equal(pack.directDependencies.length, 1);
    assert.equal(pack.directDependencies[0].file, 'src/domain/types.ts');
    assert.ok(pack.directDependencies[0].exportsPreview.some((s) => s.includes('export interface Order')));
    assert.ok(!pack.directDependencies[0].exportsPreview.some((s) => s.includes('privateHelper')));
    assert.deepEqual(pack.directDependents, ['src/ui/OrderCard.ts']);
    assert.equal(pack.applicableBoundaries.length, 1);
    assert.equal(pack.applicableBoundaries[0].name, 'domain-pure');
    assert.ok(pack.savingsPercent > 70);
    assert.ok(pack.markdown.includes('Architecture Guardrails'));
    assert.ok(pack.markdown.includes('summarizeOrder'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('buildWorkspaceRollup aggregates scores, monthly AI costs, and recurring findings across multiple repos', async () => {
  const dirA = await mkdtemp(path.join(os.tmpdir(), 'archpilot-rollup-a-'));
  const dirB = await mkdtemp(path.join(os.tmpdir(), 'archpilot-rollup-b-'));
  try {
    await mkdir(path.join(dirA, 'src'), { recursive: true });
    await writeFile(path.join(dirA, 'AGENTS.md'), '# Repo A\nRun `npm test`.\n', 'utf8');
    await writeFile(path.join(dirA, 'package.json'), JSON.stringify({ name: 'a', scripts: { test: 'echo ok' } }), 'utf8');
    await writeFile(path.join(dirA, '.gitignore'), 'node_modules\n', 'utf8');
    await writeFile(path.join(dirA, 'src/index.ts'), 'export const a = 1;\n', 'utf8');

    await mkdir(path.join(dirB, 'src'), { recursive: true });
    await writeFile(path.join(dirB, 'package.json'), JSON.stringify({ name: 'b' }), 'utf8');
    await writeFile(path.join(dirB, '.env'), 'SECRET=123\n', 'utf8');
    await writeFile(path.join(dirB, 'src/bad.ts'), 'export const run = (s: string) => eval(s);\n', 'utf8');

    const [repA, repB] = await Promise.all([auditRepository(dirA), auditRepository(dirB)]);
    const rollup = buildWorkspaceRollup([
      { name: 'repo-a', report: repA },
      { name: 'repo-b', report: repB },
    ]);

    assert.equal(rollup.repoCount, 2);
    assert.equal(rollup.repos[0].name, 'repo-b'); // Worst-first sorting
    assert.equal(rollup.repos[1].name, 'repo-a');
    assert.ok(rollup.averageScore < repA.overallScore);
    assert.ok(rollup.totalErrors > 0);
    assert.ok(rollup.topRecurringFindings.length > 0);
  } finally {
    await rm(dirA, { recursive: true, force: true });
    await rm(dirB, { recursive: true, force: true });
  }
});

test('analyzeEnvDrift detects undocumented env vars across TS/Python/Go/Java and stale keys in .env.example', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'archpilot-envdrift-'));
  try {
    await mkdir(path.join(dir, 'src'), { recursive: true });
    await writeFile(
      path.join(dir, '.env.example'),
      'DATABASE_URL=\nSTALE_OLD_KEY=\n',
      'utf8'
    );
    await writeFile(
      path.join(dir, 'src/config.ts'),
      'export const db = process.env.DATABASE_URL;\nexport const stripe = process.env.STRIPE_API_KEY;\nexport const env = process.env.NODE_ENV;\n',
      'utf8'
    );
    await writeFile(
      path.join(dir, 'src/worker.py'),
      'import os\nREDIS_URL = os.getenv("REDIS_URL")\n',
      'utf8'
    );
    await writeFile(
      path.join(dir, 'src/main.go'),
      'package main\nimport "os"\nfunc x() { _ = os.Getenv("SENTRY_DSN") }\n',
      'utf8'
    );

    const res = await analyzeEnvDrift(dir);
    assert.equal(res.envExamplePath, '.env.example');
    assert.deepEqual(
      res.undocumented.map((u) => u.name),
      ['REDIS_URL', 'SENTRY_DSN', 'STRIPE_API_KEY']
    );
    assert.deepEqual(res.unusedDocumented, ['STALE_OLD_KEY']);
    assert.ok(!res.usedVars.some((u) => u.name === 'NODE_ENV'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('buildFileImpactIndex computes direct/transitive dependents, impacted modules, and matching tests', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'archpilot-impact-'));
  try {
    await mkdir(path.join(dir, 'src/core'), { recursive: true });
    await mkdir(path.join(dir, 'src/api'), { recursive: true });
    await mkdir(path.join(dir, 'src/web'), { recursive: true });

    await writeFile(path.join(dir, 'src/core/math.ts'), 'export const add = (a: number, b: number) => a + b;\n', 'utf8');
    await writeFile(path.join(dir, 'src/core/math.test.ts'), 'import { add } from "./math";\nconsole.log(add(1, 2));\n', 'utf8');
    await writeFile(path.join(dir, 'src/api/calc.ts'), 'import { add } from "../core/math";\nexport const calc = () => add(2, 3);\n', 'utf8');
    await writeFile(path.join(dir, 'src/web/page.ts'), 'import { calc } from "../api/calc";\nexport const page = () => calc();\n', 'utf8');

    const idx = await buildFileImpactIndex(dir);
    const info = idx.byFile['src/core/math.ts'];
    assert.ok(info);
    assert.deepEqual(info.directDependents, ['src/api/calc.ts']);
    assert.deepEqual(info.transitiveDependents, ['src/api/calc.ts', 'src/web/page.ts']);
    assert.deepEqual(info.impactedModules, ['src/api', 'src/web']);
    assert.deepEqual(info.matchingTests, ['src/core/math.test.ts']);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
