import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { analyzeCodeBloat } from '../src/index.js';

async function withTempRepo(
  files: Record<string, string>,
  fn: (dir: string) => Promise<void>
): Promise<void> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'archpilot-bloat-'));
  try {
    for (const [rel, content] of Object.entries(files)) {
      const full = path.join(dir, rel);
      await mkdir(path.dirname(full), { recursive: true });
      await writeFile(full, content, 'utf8');
    }
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('analyzeCodeBloat flags stdlib-replaceable npm and Python dependencies while ignoring normal packages', async () => {
  await withTempRepo(
    {
      'package.json': JSON.stringify({
        name: 'demo',
        dependencies: {
          express: '^4.19.0',
          'node-fetch': '^3.3.2',
          uuid: '^9.0.0',
          rimraf: '^5.0.0',
          'is-odd': '^3.0.1',
          moment: '^2.30.1',
        },
      }),
      'requirements.txt': ['fastapi==0.115.0', 'six==1.16.0', 'pathlib2==2.3.7'].join('\n'),
      'app.py': 'from fastapi import FastAPI\napp = FastAPI()\n',
    },
    async (dir) => {
      const report = await analyzeCodeBloat(dir);
      const npmNames = report.stdlibReplaceableDeps
        .filter((d) => d.ecosystem === 'npm')
        .map((d) => d.name)
        .sort();
      const pyNames = report.stdlibReplaceableDeps
        .filter((d) => d.ecosystem === 'python')
        .map((d) => d.name)
        .sort();

      assert.deepEqual(npmNames, ['is-odd', 'moment', 'node-fetch', 'rimraf', 'uuid']);
      assert.deepEqual(pyNames, ['pathlib2', 'six']);
    }
  );
});

test('analyzeCodeBloat flags re-export shims and single-caller wrappers while skipping barrels and multi-caller helpers', async () => {
  await withTempRepo(
    {
      'src/core.ts': [
        'export function compute(x: number): number {',
        '  return x * 2;',
        '}',
      ].join('\n'),
      'src/shim.ts': "export { compute } from './core.js';\n",
      'src/tinyWrapper.ts': [
        "import { compute } from './core.js';",
        'export function wrappedCompute(n: number): number {',
        '  return compute(n);',
        '}',
      ].join('\n'),
      'src/sharedHelper.ts': [
        "import { compute } from './core.js';",
        'export function shared(n: number): number {',
        '  return compute(n) + 1;',
        '}',
      ].join('\n'),
      'src/index.ts': "export { compute } from './core.js';\n",
      'src/types.ts': [
        "import type { compute } from './core.js';",
        'export type ComputeFn = typeof compute;',
      ].join('\n'),
      'src/callerA.ts': [
        "import { wrappedCompute } from './tinyWrapper.js';",
        "import { shared } from './sharedHelper.js';",
        'export const a = wrappedCompute(1) + shared(2);',
      ].join('\n'),
      'src/callerB.ts': [
        "import { shared } from './sharedHelper.js';",
        'export const b = shared(3);',
      ].join('\n'),
      'test/helper.test.ts': [
        "import { wrappedCompute } from '../src/tinyWrapper.js';",
        'console.log(wrappedCompute(1));',
      ].join('\n'),
    },
    async (dir) => {
      const report = await analyzeCodeBloat(dir);
      const flagged = report.passThroughWrappers.map((w) => ({
        file: w.file,
        kind: w.kind,
      }));
      assert.deepEqual(flagged.sort((a, b) => a.file.localeCompare(b.file)), [
        { file: 'src/shim.ts', kind: 'reexport-shim' },
        { file: 'src/tinyWrapper.ts', kind: 'single-caller-wrapper' },
      ]);
      assert.ok(report.estimatedRemovableTokens > 0);
    }
  );
});

test('analyzeCodeBloat flags single-implementation abstractions while skipping multi-impl or test-faked interfaces', async () => {
  await withTempRepo(
    {
      'src/ports.ts': [
        'export interface PaymentGateway {',
        '  charge(amount: number): Promise<void>;',
        '}',
        '',
        'export interface Notifier {',
        '  notify(msg: string): void;',
        '}',
        '',
        'export abstract class BaseReporter {',
        '  abstract report(): string;',
        '}',
        '',
        'export interface DataDto {',
        '  id: string;',
        '}',
      ].join('\n'),
      'src/impls.ts': [
        "import type { BaseReporter, Notifier, PaymentGateway } from './ports.js';",
        '',
        'export class StripeGateway implements PaymentGateway {',
        '  async charge(): Promise<void> {}',
        '}',
        '',
        'export class EmailNotifier implements Notifier {',
        '  notify(): void {}',
        '}',
        '',
        'export class JsonReporter extends BaseReporter {',
        "  report(): string { return '{}'; }",
        '}',
      ].join('\n'),
      'test/notifier.test.ts': [
        "import type { Notifier } from '../src/ports.js';",
        'class FakeNotifier implements Notifier {',
        '  notify(): void {}',
        '}',
        'void FakeNotifier;',
      ].join('\n'),
    },
    async (dir) => {
      const report = await analyzeCodeBloat(dir);
      assert.deepEqual(
        report.singleImplAbstractions.map((a) => ({
          name: a.name,
          kind: a.kind,
          implementedClass: a.implementedClass,
        })),
        [
          { name: 'PaymentGateway', kind: 'interface', implementedClass: 'StripeGateway' },
          { name: 'BaseReporter', kind: 'abstract-class', implementedClass: 'JsonReporter' },
        ]
      );
    }
  );
});

test('analyzeCodeBloat produces zero false positives on the ArchPilot repository', async () => {
  const repoRoot = path.resolve(process.cwd(), '..', '..');
  const report = await analyzeCodeBloat(repoRoot);
  assert.equal(report.totalFindings, 0, JSON.stringify(report, null, 2));
});
