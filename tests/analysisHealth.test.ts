/**
 * Phase 2A: Structured Warnings, Analysis Health, and Verbose Diagnostics
 *
 * These tests verify that internal analysis failures are captured as
 * structured warnings instead of being silently swallowed, and that
 * health reflects the actual state of the run.
 *
 * To force file-analysis failures without mocking `fs` (which is awkward in
 * ESM), the tests create a *directory* at a path the analyzer expects to be
 * a file. `fs.readFileSync` on a directory throws `EISDIR`, which exercises
 * the same code path as a real read failure.
 */

import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { analyzeProject } from '../src/analyzers';
import { buildDependencyGraph } from '../src/analyzers/blastRadius';
import { formatConsoleOutput } from '../src/output/formatters/dsConsole';
import { formatJsonOutput } from '../src/output/formatters/dsJson';
import type { AnalysisResult, AnalysisWarning } from '../src/core/analyze';

function makeTempDir(prefix = 'dsense-health-'): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeFile(root: string, rel: string, content: string): string {
  const full = path.join(root, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
  return rel;
}

/**
 * Create a directory at `rel` so that any `readFileSync(rel)` throws EISDIR.
 * This simulates a file the analyzer cannot read.
 */
function makeUnreadable(root: string, rel: string): string {
  const full = path.join(root, rel);
  fs.mkdirSync(full, { recursive: true });
  return rel;
}

/** Strip ANSI escape codes so assertions don't depend on chalk styling. */
function stripAnsi(s: string): string {
  // eslint-disable-next-line no-control-regex
  return s.replace(/\x1b\[[0-9;]*m/g, '');
}

function makeResult(overrides: Partial<AnalysisResult> = {}): AnalysisResult {
  return {
    success: true,
    exitCode: 0,
    failReasons: [],
    meta: {
      cwd: '/tmp/repo',
      scope: 'branch',
      base: 'main',
      branch: 'feature',
      profile: 'minimal',
      detector: 'auto',
      configSource: 'defaults',
      isDiffAnalysis: true,
      timestamp: '2026-01-01T00:00:00.000Z',
    },
    summary: {
      changedCount: 0,
      analyzedCount: 0,
      ignoredCount: 0,
      highestRisk: 0,
      blockerCount: 0,
      warningCount: 0,
      infoCount: 0,
    },
    files: [],
    ignoredFiles: [],
    evaluation: null,
    warnings: [],
    health: {
      filesAttempted: 0,
      filesAnalyzed: 0,
      filesSkipped: 0,
      filesFailed: 0,
      warningsCount: 0,
      status: 'healthy',
    },
    config: {} as never,
    ...overrides,
  };
}

describe('Phase 2A: structured warnings', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const d of tempDirs) {
      try {
        fs.rmSync(d, { recursive: true, force: true });
      } catch {
        // ignore
      }
    }
    tempDirs.length = 0;
  });

  it('captures a FILE_ANALYSIS_FAILED warning when a file cannot be read', async () => {
    const root = makeTempDir();
    tempDirs.push(root);
    writeFile(root, 'good.ts', 'export const ok = 1;\n');
    makeUnreadable(root, 'bad.ts');

    const result = await analyzeProject({
      rootPath: root,
      files: ['good.ts', 'bad.ts'],
      detectorProfile: 'generic',
    });

    expect(result.stats.filesAttempted).toBe(2);
    expect(result.stats.filesFailed).toBe(1);
    expect(result.stats.filesAnalyzed).toBe(1);

    const failed = result.warnings.find((w) => w.code === 'FILE_ANALYSIS_FAILED');
    expect(failed).toBeDefined();
    expect(failed!.phase).toBe('file-analysis');
    expect(failed!.severity).toBe('error');
    expect(failed!.recoverable).toBe(true);
    expect(failed!.path).toContain('bad.ts');
    expect(typeof failed!.cause).toBe('string');
    expect(failed!.cause!.length).toBeGreaterThan(0);
  });

  it('does not crash the whole analysis when one file fails', async () => {
    const root = makeTempDir();
    tempDirs.push(root);
    writeFile(root, 'a.ts', 'export const a = 1;\n');
    makeUnreadable(root, 'b.ts');
    writeFile(root, 'c.ts', 'export const c = 3;\n');

    const result = await analyzeProject({
      rootPath: root,
      files: ['a.ts', 'b.ts', 'c.ts'],
      detectorProfile: 'generic',
    });

    expect(result.analyzedFiles.length).toBe(2);
    expect(result.stats.filesFailed).toBe(1);
    expect(result.warnings.some((w) => w.code === 'FILE_ANALYSIS_FAILED')).toBe(true);
  });

  it('captures a DEPGRAPH_FILE_READ_FAILED warning when graph build fails on a file', () => {
    const root = makeTempDir();
    tempDirs.push(root);
    writeFile(root, 'a.ts', 'export const a = 1;\n');
    makeUnreadable(root, 'broken.ts');

    const warnings: AnalysisWarning[] = [];
    buildDependencyGraph(root, ['a.ts', 'broken.ts'], warnings);

    const warn = warnings.find((w) => w.code === 'DEPGRAPH_FILE_READ_FAILED');
    expect(warn).toBeDefined();
    expect(warn!.phase).toBe('dependency-graph');
    expect(warn!.severity).toBe('warning');
    expect(warn!.path).toContain('broken.ts');
  });

  it('reports import resolution stats on the dependency graph', () => {
    const root = makeTempDir();
    tempDirs.push(root);
    writeFile(
      root,
      'a.ts',
      "import { b } from './b';\nimport { z } from './does-not-exist';\nexport const a = 1;\n",
    );
    writeFile(root, 'b.ts', 'export const b = 1;\n');

    const graph = buildDependencyGraph(root, ['a.ts', 'b.ts']);

    expect(graph.importsAttempted).toBeGreaterThanOrEqual(2);
    expect(graph.importsResolved).toBeGreaterThanOrEqual(1);
    expect(graph.importsResolved! < graph.importsAttempted!).toBe(true);
  });

  it('skipped files (not existing) do not produce a warning', async () => {
    const root = makeTempDir();
    tempDirs.push(root);
    writeFile(root, 'a.ts', 'export const a = 1;\n');

    const result = await analyzeProject({
      rootPath: root,
      files: ['a.ts', 'does-not-exist.ts'],
      detectorProfile: 'generic',
    });

    expect(result.stats.filesSkipped).toBe(1);
    expect(result.stats.filesFailed).toBe(0);
    expect(result.warnings.length).toBe(0);
  });
});

describe('Phase 2A: analysis health computation', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const d of tempDirs) {
      try {
        fs.rmSync(d, { recursive: true, force: true });
      } catch {
        // ignore
      }
    }
    tempDirs.length = 0;
  });

  it('JSON output marks a clean run as healthy', () => {
    const result = makeResult({
      health: {
        filesAttempted: 5,
        filesAnalyzed: 5,
        filesSkipped: 0,
        filesFailed: 0,
        warningsCount: 0,
        status: 'healthy',
      },
    });
    const json = JSON.parse(formatJsonOutput(result));
    expect(json.health.status).toBe('healthy');
    expect(json.health.filesAnalyzed).toBe(5);
  });

  it('stats reflect a degraded run (1 of 5 failed)', async () => {
    const root = makeTempDir();
    tempDirs.push(root);
    writeFile(root, 'ok1.ts', 'export const a = 1;\n');
    writeFile(root, 'ok2.ts', 'export const b = 2;\n');
    writeFile(root, 'ok3.ts', 'export const c = 3;\n');
    writeFile(root, 'ok4.ts', 'export const d = 4;\n');
    makeUnreadable(root, 'broken.ts');

    const analysis = await analyzeProject({
      rootPath: root,
      files: ['ok1.ts', 'ok2.ts', 'ok3.ts', 'ok4.ts', 'broken.ts'],
      detectorProfile: 'generic',
    });

    // 1 / 5 = 20% failure -> handled as degraded by computeHealth.
    expect(analysis.stats.filesFailed).toBe(1);
    expect(analysis.stats.filesAttempted).toBe(5);
    expect(analysis.stats.filesAnalyzed).toBe(4);
  });

  it('stats reflect a partial run (2 of 3 failed)', async () => {
    const root = makeTempDir();
    tempDirs.push(root);
    writeFile(root, 'ok.ts', 'export const a = 1;\n');
    makeUnreadable(root, 'bad1.ts');
    makeUnreadable(root, 'bad2.ts');

    const analysis = await analyzeProject({
      rootPath: root,
      files: ['ok.ts', 'bad1.ts', 'bad2.ts'],
      detectorProfile: 'generic',
    });

    // 2/3 ~= 66% failure -> partial per computeHealth rules.
    expect(analysis.stats.filesFailed).toBe(2);
    expect(analysis.stats.filesAnalyzed).toBe(1);
  });
});

describe('Phase 2A: verbose CLI output', () => {
  it('default output does not dump internal warnings inline', () => {
    const result = makeResult({
      warnings: [
        {
          code: 'FILE_ANALYSIS_FAILED',
          message: 'Failed to analyze foo.ts',
          phase: 'file-analysis',
          severity: 'error',
          recoverable: true,
        },
      ],
      health: {
        filesAttempted: 3,
        filesAnalyzed: 2,
        filesSkipped: 0,
        filesFailed: 1,
        warningsCount: 1,
        status: 'degraded',
      },
    });

    const out = stripAnsi(formatConsoleOutput(result));
    expect(out).not.toContain('Warnings by phase');
    expect(out).not.toContain('Failed to analyze foo.ts');
    expect(out).toContain('Analysis health: degraded');
    expect(out).toContain('--verbose');
  });

  it('default output stays clean on a healthy run (no diagnostics noise)', () => {
    const out = stripAnsi(formatConsoleOutput(makeResult()));
    expect(out).not.toContain('Analysis health');
    expect(out).not.toContain('Analysis Diagnostics');
    expect(out).not.toContain('Warnings by phase');
  });

  it('verbose output shows health, warnings grouped by phase, and causes', () => {
    const result = makeResult({
      warnings: [
        {
          code: 'FILE_ANALYSIS_FAILED',
          message: 'Failed to analyze foo.ts',
          path: 'src/foo.ts',
          phase: 'file-analysis',
          severity: 'error',
          recoverable: true,
          cause: 'EACCES: permission denied',
        },
        {
          code: 'CONFIG_WARNING',
          message: 'deprecated option used',
          phase: 'config',
          severity: 'info',
          recoverable: true,
        },
      ],
      health: {
        filesAttempted: 3,
        filesAnalyzed: 2,
        filesSkipped: 0,
        filesFailed: 1,
        warningsCount: 2,
        importResolutionRate: 0.75,
        status: 'degraded',
      },
    });

    const out = stripAnsi(formatConsoleOutput(result, { verbose: true }));
    expect(out).toContain('Analysis Diagnostics');
    expect(out).toContain('Health:');
    expect(out).toContain('degraded');
    expect(out).toContain('Files attempted:     3');
    expect(out).toContain('Files failed:        1');
    expect(out).toContain('Import resolution:   75%');
    expect(out).toContain('Warnings by phase');
    expect(out).toContain('[file-analysis]');
    expect(out).toContain('[config]');
    expect(out).toContain('Failed to analyze foo.ts');
    expect(out).toContain('cause: EACCES: permission denied');
  });

  it('verbose output on a healthy run shows diagnostics block but no warning entries', () => {
    const result = makeResult({
      health: {
        filesAttempted: 4,
        filesAnalyzed: 4,
        filesSkipped: 0,
        filesFailed: 0,
        warningsCount: 0,
        status: 'healthy',
      },
    });
    const out = stripAnsi(formatConsoleOutput(result, { verbose: true }));
    expect(out).toContain('Analysis Diagnostics');
    expect(out).toContain('healthy');
    expect(out).not.toContain('Warnings by phase');
  });
});

describe('Phase 2A: JSON output includes warnings and health', () => {
  it('serializes warnings with phase, severity, recoverable, cause', () => {
    const result = makeResult({
      warnings: [
        {
          code: 'DEPGRAPH_FILE_READ_FAILED',
          message: 'Failed to read file for dependency graph: src/x.ts',
          path: 'src/x.ts',
          phase: 'dependency-graph',
          severity: 'warning',
          recoverable: true,
          cause: 'ENOENT',
        },
      ],
      health: {
        filesAttempted: 10,
        filesAnalyzed: 9,
        filesSkipped: 1,
        filesFailed: 0,
        warningsCount: 1,
        importResolutionRate: 0.8,
        status: 'healthy',
      },
    });

    const json = JSON.parse(formatJsonOutput(result));
    expect(json.warnings).toHaveLength(1);
    expect(json.warnings[0]).toMatchObject({
      code: 'DEPGRAPH_FILE_READ_FAILED',
      phase: 'dependency-graph',
      severity: 'warning',
      recoverable: true,
      cause: 'ENOENT',
    });
    expect(json.health.status).toBe('healthy');
    expect(json.health.filesAnalyzed).toBe(9);
    expect(json.health.importResolutionRate).toBeCloseTo(0.8, 2);
  });
});
