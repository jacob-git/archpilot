import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  getArchPilotSkills,
  installArchPilotSkills,
  resolveSkillsDir,
} from '../src/index.js';

test('getArchPilotSkills returns 8 concise skills with valid YAML frontmatter', () => {
  const skills = getArchPilotSkills();
  assert.equal(skills.length, 8);

  const ids = new Set(skills.map((s) => s.id));
  assert.equal(ids.size, 8);
  for (const expectedId of [
    'archpilot-requirements',
    'archpilot-plan',
    'archpilot-code',
    'archpilot-review',
    'archpilot-sdlc',
    'archpilot-cleanup',
    'archpilot-migrate',
    'archpilot-audit',
  ]) {
    assert.ok(ids.has(expectedId), `Expected skill ${expectedId}`);
  }

  for (const skill of skills) {
    assert.ok(skill.name === skill.id, `Expected skill name to match id (${skill.id})`);
    assert.ok(skill.description.trim().length >= 20, `Expected non-empty description for ${skill.id}`);

    const frontmatterMatch = /^---\nname: ([^\n]+)\ndescription: ([^\n]+)\n---\n/.exec(skill.content);
    assert.ok(frontmatterMatch, `Expected YAML frontmatter in ${skill.id}`);
    assert.equal(frontmatterMatch[1], skill.name);
    assert.equal(frontmatterMatch[2], skill.description);

    const lineCount = skill.content.split(/\r?\n/).length;
    assert.ok(lineCount <= 110, `${skill.id} should stay concise (<= 110 lines, got ${lineCount})`);

    const estTokens = Math.ceil(skill.content.length / 4);
    assert.ok(estTokens <= 1200, `${skill.id} should stay <= 1200 tokens (got ${estTokens})`);
  }
});

test('repo-root skills/<id>/SKILL.md files match getArchPilotSkills() verbatim', async () => {
  const repoRoot = path.resolve(process.cwd(), '..', '..');
  const skills = getArchPilotSkills();

  for (const skill of skills) {
    const filePath = path.join(repoRoot, 'skills', skill.id, 'SKILL.md');
    const diskContent = await readFile(filePath, 'utf8');
    assert.equal(diskContent, skill.content, `skills/${skill.id}/SKILL.md is out of sync with packages/core/src/skills.ts`);
  }
});

test('installArchPilotSkills installs, skips existing, and overwrites when requested', async () => {
  assert.equal(resolveSkillsDir('agents'), '.agents/skills');
  assert.equal(resolveSkillsDir('claude'), '.claude/skills');
  assert.equal(resolveSkillsDir('cursor'), '.cursor/skills');
  assert.equal(resolveSkillsDir('github'), '.github/skills');

  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'archpilot-skills-'));
  try {
    const first = await installArchPilotSkills(tmpDir, { target: 'agents' });
    assert.equal(first.target, 'agents');
    assert.equal(first.targetDir, '.agents/skills');
    assert.equal(first.created.length, 8);
    assert.equal(first.skipped.length, 0);
    assert.equal(first.overwritten.length, 0);

    const codeSkillPath = path.join(tmpDir, '.agents/skills/archpilot-code/SKILL.md');
    await writeFile(codeSkillPath, 'custom override\n', 'utf8');

    const second = await installArchPilotSkills(tmpDir, { target: 'agents', overwrite: false });
    assert.equal(second.created.length, 0);
    assert.equal(second.skipped.length, 8);
    assert.equal(second.overwritten.length, 0);
    assert.equal(await readFile(codeSkillPath, 'utf8'), 'custom override\n');

    const third = await installArchPilotSkills(tmpDir, { target: 'agents', overwrite: true });
    assert.equal(third.created.length, 0);
    assert.equal(third.skipped.length, 0);
    assert.equal(third.overwritten.length, 8);
    assert.ok((await readFile(codeSkillPath, 'utf8')).includes('# ArchPilot Code'));

    const claudeRes = await installArchPilotSkills(tmpDir, { target: 'claude' });
    assert.equal(claudeRes.targetDir, '.claude/skills');
    assert.equal(claudeRes.created.length, 8);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test('Claude plugin and marketplace manifests stay in sync with bundled skills', async () => {
  const repoRoot = path.resolve(process.cwd(), '..', '..');
  const rootPkg = JSON.parse(await readFile(path.join(repoRoot, 'package.json'), 'utf8')) as {
    version: string;
  };
  const pluginManifest = JSON.parse(
    await readFile(path.join(repoRoot, '.claude-plugin', 'plugin.json'), 'utf8')
  ) as {
    name: string;
    version: string;
    skills: string[];
    mcpServers: Record<string, { command: string; args: string[] }>;
  };
  const marketplaceManifest = JSON.parse(
    await readFile(path.join(repoRoot, '.claude-plugin', 'marketplace.json'), 'utf8')
  ) as {
    name: string;
    plugins: Array<{ name: string; version: string; source: string }>;
  };

  assert.equal(pluginManifest.name, 'archpilot');
  assert.equal(pluginManifest.version, rootPkg.version);
  assert.deepEqual(pluginManifest.mcpServers.archpilot, {
    command: 'npx',
    args: ['-y', 'archpilot', 'mcp'],
  });

  const expectedSkills = getArchPilotSkills().map((s) => `./skills/${s.id}`).sort();
  assert.deepEqual([...pluginManifest.skills].sort(), expectedSkills);

  for (const relSkillDir of pluginManifest.skills) {
    const skillMd = await readFile(path.join(repoRoot, relSkillDir, 'SKILL.md'), 'utf8');
    assert.ok(skillMd.startsWith('---\nname: '), `Missing frontmatter in ${relSkillDir}/SKILL.md`);
  }

  assert.equal(marketplaceManifest.name, 'archpilot');
  const entry = marketplaceManifest.plugins.find((p) => p.name === 'archpilot');
  assert.ok(entry, 'Expected archpilot entry in marketplace.json');
  assert.equal(entry.source, './');
  assert.equal(entry.version, rootPkg.version);
});
