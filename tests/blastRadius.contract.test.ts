/**
 * Blast radius contract
 *
 * Blast radius answers "how many files import this file". It is one of the
 * three headline features, and it was reporting 0 for almost every real pull
 * request: the dependency graph was built from `analysis.analyzedFiles`, i.e.
 * only the changed files, so any importer outside the diff was invisible.
 *
 * The numbers looked plausible when dogfooding on a 31-file diff, because
 * those files import each other. On a two-file PR it was always 0 / "isolated".
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { execSync } from 'child_process';
import { analyze } from '../src/core/analyze';
import { buildDependencyGraph, calculateBlastRadiusFromGraph } from '../src/analyzers/blastRadius';
import { findProjectFiles } from '../src/analyzers';

describe('Blast radius', () => {
  let tempDir: string;

  /** A project where `src/core/target.ts` is imported by `importerCount` files. */
  function scaffold(importerCount: number): void {
    const coreDir = path.join(tempDir, 'src', 'core');
    const featureDir = path.join(tempDir, 'src', 'features');
    fs.mkdirSync(coreDir, { recursive: true });
    fs.mkdirSync(featureDir, { recursive: true });

    fs.writeFileSync(path.join(coreDir, 'target.ts'), 'export const config = { retries: 1 };\n');

    for (let i = 0; i < importerCount; i++) {
      fs.writeFileSync(
        path.join(featureDir, `feature${i}.ts`),
        `import { config } from '../core/target';
export const retries${i} = config.retries;
`,
      );
    }

    execSync('git add .', { cwd: tempDir, stdio: 'pipe' });
    execSync('git commit -m "scaffold"', { cwd: tempDir, stdio: 'pipe' });
  }

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'diffesense-blast-'));
    execSync('git init', { cwd: tempDir, stdio: 'pipe' });
    execSync('git config user.email "test@test.com"', { cwd: tempDir, stdio: 'pipe' });
    execSync('git config user.name "Test"', { cwd: tempDir, stdio: 'pipe' });
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('counts dependents that are outside the diff', async () => {
    scaffold(8);

    // Change only the target. All eight importers are untouched, so a
    // diff-scoped graph sees none of them.
    fs.writeFileSync(
      path.join(tempDir, 'src', 'core', 'target.ts'),
      'export const config = { retries: 5 };\n',
    );

    const result = await analyze({ cwd: tempDir, scope: 'working' });
    const target = result.files.find((f) => f.path.endsWith('core/target.ts'));

    expect(target, 'the changed file must be analyzed').toBeDefined();
    expect(target!.blastRadius).toBe(8);
  });

  it('reports 0 for a genuinely isolated file', async () => {
    scaffold(3);

    const orphan = path.join(tempDir, 'src', 'features', 'orphan.ts');
    fs.writeFileSync(orphan, 'export const unused = true;\n');
    execSync('git add .', { cwd: tempDir, stdio: 'pipe' });
    execSync('git commit -m "orphan"', { cwd: tempDir, stdio: 'pipe' });

    fs.writeFileSync(orphan, 'export const unused = false;\n');

    const result = await analyze({ cwd: tempDir, scope: 'working' });
    const file = result.files.find((f) => f.path.endsWith('orphan.ts'));
    expect(file!.blastRadius).toBe(0);
  });

  it('counts transitive dependents, not just direct ones', async () => {
    const srcDir = path.join(tempDir, 'src');
    fs.mkdirSync(srcDir, { recursive: true });

    // c -> b -> a  (a is the target; b imports a, c imports b)
    fs.writeFileSync(path.join(srcDir, 'a.ts'), 'export const a = 1;\n');
    fs.writeFileSync(path.join(srcDir, 'b.ts'), "import { a } from './a';\nexport const b = a;\n");
    fs.writeFileSync(path.join(srcDir, 'c.ts'), "import { b } from './b';\nexport const c = b;\n");
    execSync('git add .', { cwd: tempDir, stdio: 'pipe' });
    execSync('git commit -m "chain"', { cwd: tempDir, stdio: 'pipe' });

    fs.writeFileSync(path.join(srcDir, 'a.ts'), 'export const a = 2;\n');

    const result = await analyze({ cwd: tempDir, scope: 'working' });
    const target = result.files.find((f) => f.path.endsWith('a.ts'));
    expect(target!.blastRadius).toBe(2);
  });

  it('honours --no-blast-radius', async () => {
    scaffold(8);
    fs.writeFileSync(
      path.join(tempDir, 'src', 'core', 'target.ts'),
      'export const config = { retries: 9 };\n',
    );

    const result = await analyze({ cwd: tempDir, scope: 'working', skipBlastRadius: true });
    const target = result.files.find((f) => f.path.endsWith('core/target.ts'));
    expect(target!.blastRadius).toBe(0);
  });

  it('reports an import resolution rate once imports were attempted', async () => {
    scaffold(4);
    fs.writeFileSync(
      path.join(tempDir, 'src', 'core', 'target.ts'),
      'export const config = { retries: 3 };\n',
    );

    const result = await analyze({ cwd: tempDir, scope: 'working' });
    expect(result.health.importResolutionRate).toBeGreaterThan(0.9);
  });

  describe('graph keys', () => {
    it('are forward-slashed so lookups match on every platform', () => {
      const srcDir = path.join(tempDir, 'src', 'deep', 'nested');
      fs.mkdirSync(srcDir, { recursive: true });
      fs.writeFileSync(path.join(srcDir, 'leaf.ts'), 'export const leaf = 1;\n');
      fs.writeFileSync(
        path.join(tempDir, 'src', 'root.ts'),
        "import { leaf } from './deep/nested/leaf';\nexport const r = leaf;\n",
      );

      const files = findProjectFiles(tempDir);
      const graph = buildDependencyGraph(tempDir, files);

      for (const key of graph.dependencies.keys()) {
        expect(key).not.toContain('\\');
      }

      const radius = calculateBlastRadiusFromGraph('src/deep/nested/leaf.ts', graph);
      expect(radius.totalDependents).toBe(1);
    });
  });

  describe('findProjectFiles', () => {
    it('spans the whole project, including tests', () => {
      const srcDir = path.join(tempDir, 'src');
      fs.mkdirSync(srcDir, { recursive: true });
      fs.writeFileSync(path.join(srcDir, 'mod.ts'), 'export const m = 1;\n');
      fs.writeFileSync(path.join(srcDir, 'mod.test.ts'), "import { m } from './mod';\n");

      const files = findProjectFiles(tempDir).map((f) => f.replace(/\\/g, '/'));

      // A change that breaks a test file has a blast radius of one, so test
      // files belong in the graph.
      expect(files).toContain('src/mod.ts');
      expect(files).toContain('src/mod.test.ts');
    });

    it('honours user exclude patterns', () => {
      const srcDir = path.join(tempDir, 'src');
      const vendorDir = path.join(tempDir, 'vendor');
      fs.mkdirSync(srcDir, { recursive: true });
      fs.mkdirSync(vendorDir, { recursive: true });
      fs.writeFileSync(path.join(srcDir, 'mod.ts'), 'export const m = 1;\n');
      fs.writeFileSync(path.join(vendorDir, 'lib.ts'), 'export const v = 1;\n');

      const files = findProjectFiles(tempDir, { excludePatterns: ['vendor'] }).map((f) =>
        f.replace(/\\/g, '/'),
      );

      expect(files).toContain('src/mod.ts');
      expect(files).not.toContain('vendor/lib.ts');
    });
  });
});
