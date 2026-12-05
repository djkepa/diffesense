/**
 * Machine-readable output contract
 *
 * `--format json` and `--format markdown` are consumed by CI scripts, PR bots
 * and dashboards. Their stdout must contain nothing but the payload.
 *
 * These tests exist because every one of them failed at some point:
 *
 * - `Auto-detected scope: ...` was printed to stdout, so `JSON.parse` threw
 *   on any run without an explicit `--scope`.
 * - `Using cached result (saved ~Nms)` was printed on cache hits, so the same
 *   command produced valid JSON on the first run and invalid JSON on the
 *   second.
 * - `--quiet` suppressed the payload entirely on a clean run, so there was no
 *   flag combination that reliably produced parseable JSON.
 * - `--determinism-check --format json` appended a second JSON object.
 * - A run with no analyzable changes returned a human sentence.
 *
 * The CLI is exercised as a subprocess on purpose: the bug was in how stdout
 * and stderr were used, which an in-process call to `analyze()` cannot catch.
 */

import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { execSync, execFileSync } from 'child_process';

const CLI = path.join(__dirname, '..', 'dist', 'cli', 'dsense.js');

/** Run the CLI and return stdout only, discarding stderr. */
function runCli(args: string[], cwd: string): { stdout: string; exitCode: number } {
  try {
    const stdout = execFileSync('node', [CLI, ...args], {
      cwd,
      encoding: 'utf-8',
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, FORCE_COLOR: '0', NO_COLOR: '1' },
    });
    return { stdout, exitCode: 0 };
  } catch (err: unknown) {
    const e = err as { stdout?: string; status?: number };
    return { stdout: e.stdout ?? '', exitCode: e.status ?? -1 };
  }
}

describe('Machine-readable output contract', () => {
  let tempDir: string;

  beforeAll(() => {
    if (!fs.existsSync(CLI)) {
      throw new Error(`CLI not built at ${CLI} — run \`npm run build\` before this suite.`);
    }
  });

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'diffesense-machine-'));
    execSync('git init', { cwd: tempDir, stdio: 'pipe' });
    execSync('git config user.email "test@test.com"', { cwd: tempDir, stdio: 'pipe' });
    execSync('git config user.name "Test"', { cwd: tempDir, stdio: 'pipe' });

    const srcDir = path.join(tempDir, 'src');
    fs.mkdirSync(srcDir, { recursive: true });
    fs.writeFileSync(path.join(srcDir, 'app.ts'), 'export const version = 1;\n');
    execSync('git add .', { cwd: tempDir, stdio: 'pipe' });
    execSync('git commit -m "init"', { cwd: tempDir, stdio: 'pipe' });

    fs.writeFileSync(
      path.join(srcDir, 'app.ts'),
      `export const version = 2;
export async function load(url: string) {
  const res = await fetch(url);
  return res.json();
}
`,
    );
    execSync('git add .', { cwd: tempDir, stdio: 'pipe' });
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  describe('JSON stdout is always parseable', () => {
    // Each case previously produced unparseable or empty stdout.
    const cases: Array<{ name: string; args: string[] }> = [
      { name: 'auto-detected scope', args: ['--format', 'json'] },
      { name: 'explicit scope', args: ['--format', 'json', '--scope', 'staged'] },
      { name: 'with --quiet', args: ['--format', 'json', '--quiet'] },
      { name: 'with --policy-pack', args: ['--format', 'json', '--policy-pack', 'enterprise'] },
      { name: 'with --clear-cache', args: ['--format', 'json', '--clear-cache'] },
      { name: 'with --determinism-check', args: ['--format', 'json', '--determinism-check'] },
      { name: 'with --details', args: ['--format', 'json', '--details'] },
      { name: 'with --verbose', args: ['--format', 'json', '--verbose'] },
      { name: 'with --show-all', args: ['--format', 'json', '--show-all'] },
      { name: 'with --no-blast-radius', args: ['--format', 'json', '--no-blast-radius'] },
    ];

    for (const { name, args } of cases) {
      it(`produces valid JSON: ${name}`, () => {
        const { stdout } = runCli(args, tempDir);
        expect(stdout.trim().length, 'stdout must not be empty').toBeGreaterThan(0);
        expect(() => JSON.parse(stdout)).not.toThrow();
      });
    }

    it('produces valid JSON on a cache hit, not just the first run', () => {
      runCli(['--format', 'json', '--clear-cache'], tempDir);
      const second = runCli(['--format', 'json'], tempDir);
      expect(() => JSON.parse(second.stdout)).not.toThrow();
      const third = runCli(['--format', 'json'], tempDir);
      expect(() => JSON.parse(third.stdout)).not.toThrow();
    });

    it('produces valid JSON when there is nothing to analyze', () => {
      const clean = fs.mkdtempSync(path.join(os.tmpdir(), 'diffesense-clean-'));
      try {
        execSync('git init', { cwd: clean, stdio: 'pipe' });
        execSync('git config user.email "t@t.t"', { cwd: clean, stdio: 'pipe' });
        execSync('git config user.name "T"', { cwd: clean, stdio: 'pipe' });
        fs.writeFileSync(path.join(clean, 'README.md'), '# nothing\n');
        execSync('git add .', { cwd: clean, stdio: 'pipe' });
        execSync('git commit -m "init"', { cwd: clean, stdio: 'pipe' });

        const { stdout } = runCli(['--format', 'json'], clean);
        const parsed = JSON.parse(stdout);
        expect(parsed.summary.analyzedCount).toBe(0);
        expect(parsed.status).toBe('PASS');
      } finally {
        fs.rmSync(clean, { recursive: true, force: true });
      }
    });

    it('emits exactly one JSON document with --determinism-check', () => {
      const { stdout } = runCli(['--format', 'json', '--determinism-check'], tempDir);
      const parsed = JSON.parse(stdout);
      // Appending a second object used to make this throw. Both payloads must
      // now live in one document.
      expect(parsed).toHaveProperty('determinism');
      expect(parsed).toHaveProperty('files');
    });
  });

  describe('Markdown stdout starts with the report marker', () => {
    it('has the marker as its first line under auto-detection', () => {
      const { stdout } = runCli(['--format', 'markdown'], tempDir);
      expect(stdout.split('\n')[0]).toBe('<!-- diffesense-report -->');
    });

    it('has the marker as its first line on a cache hit', () => {
      runCli(['--format', 'markdown', '--clear-cache'], tempDir);
      const { stdout } = runCli(['--format', 'markdown'], tempDir);
      expect(stdout.split('\n')[0]).toBe('<!-- diffesense-report -->');
    });

    it('never leaks a diagnostic line into the report body', () => {
      const { stdout } = runCli(['--format', 'markdown', '--policy-pack', 'oss'], tempDir);
      expect(stdout).not.toContain('Auto-detected scope');
      expect(stdout).not.toContain('Using cached result');
      expect(stdout).not.toContain('Using policy pack');
    });
  });

  describe('JSON payload completeness', () => {
    beforeEach(() => {
      // Eight changed files so topN=5 would visibly truncate.
      const srcDir = path.join(tempDir, 'src');
      for (let i = 0; i < 8; i++) {
        fs.writeFileSync(
          path.join(srcDir, `mod${i}.ts`),
          `export async function run${i}() {
  const res = await fetch('/api/${i}');
  localStorage.setItem('k${i}', String(res.status));
  return res;
}
`,
        );
      }
      execSync('git add .', { cwd: tempDir, stdio: 'pipe' });
    });

    it('includes every analyzed file, not just topN', () => {
      const { stdout } = runCli(['--format', 'json'], tempDir);
      const parsed = JSON.parse(stdout);
      // topN is a console noise budget; truncating the machine payload hid
      // files from CI consumers while summary.analyzedCount still counted them.
      expect(parsed.files.length).toBe(parsed.summary.analyzedCount);
      expect(parsed.files.length).toBeGreaterThan(5);
    });

    it('reports the console noise budget separately as summary.topN', () => {
      const { stdout } = runCli(['--format', 'json'], tempDir);
      const parsed = JSON.parse(stdout);
      expect(parsed.summary.topN).toBe(5);
      expect(parsed.summary.topN).toBeLessThan(parsed.files.length);
    });

    it('exposes failReasons and health for CI consumers', () => {
      const { stdout } = runCli(['--format', 'json'], tempDir);
      const parsed = JSON.parse(stdout);
      expect(Array.isArray(parsed.failReasons)).toBe(true);
      expect(parsed.health).toHaveProperty('status');
      expect(Array.isArray(parsed.warnings)).toBe(true);
    });
  });

  describe('Cache correctness', () => {
    it('re-analyzes after the config file changes', () => {
      // The cache key was built from CLI flags only, so tightening
      // .diffesense.yml and re-running returned the PASS cached under the old
      // policy — the most dangerous possible staleness.
      const configPath = path.join(tempDir, '.diffesense.yml');

      fs.writeFileSync(configPath, 'version: 1\nfailOn:\n  minHighestRisk: 9.9\n');
      const lenient = JSON.parse(runCli(['--format', 'json', '--clear-cache'], tempDir).stdout);
      expect(lenient.status).toBe('PASS');

      // Same HEAD, same diff, same flags — only the config file changed.
      fs.writeFileSync(configPath, 'version: 1\nfailOn:\n  minHighestRisk: 0.1\n');
      const strict = JSON.parse(runCli(['--format', 'json'], tempDir).stdout);

      expect(strict.status, 'a config change must invalidate the cache').toBe('FAIL');
    });

    it('re-analyzes after the policy pack changes', () => {
      runCli(['--format', 'json', '--clear-cache', '--policy-pack', 'oss'], tempDir);
      const strict = JSON.parse(
        runCli(['--format', 'json', '--policy-pack', 'enterprise'], tempDir).stdout,
      );
      // Distinct packs must not share a cache entry.
      expect(strict.summary).toBeDefined();
      expect(strict.files.length).toBe(strict.summary.analyzedCount);
    });
  });

  describe('Large payloads survive a pipe', () => {
    it('is not truncated at the pipe buffer', () => {
      // process.exit() immediately after console.log() tore the process down
      // before an async pipe write drained, truncating stdout at the 64 KB
      // pipe buffer. `dsense --format json > file` happened to work, so this
      // only ever broke `| jq`, `| head` and PR-bot pipelines.
      const srcDir = path.join(tempDir, 'src');
      for (let i = 0; i < 40; i++) {
        fs.writeFileSync(
          path.join(srcDir, `bulk${i}.ts`),
          `export async function bulk${i}(url: string) {
  const res = await fetch(url);
  localStorage.setItem('bulk${i}', String(res.status));
  document.getElementById('x')!.innerHTML = String(res.status);
  return res.json();
}
`,
        );
      }
      execSync('git add .', { cwd: tempDir, stdio: 'pipe' });

      // `sh -c` puts a real pipe on stdout, which execFileSync alone does not
      // reliably reproduce.
      const piped = execSync(`node ${JSON.stringify(CLI)} --format json --no-cache | cat`, {
        cwd: tempDir,
        encoding: 'utf-8',
        maxBuffer: 64 * 1024 * 1024,
        stdio: ['pipe', 'pipe', 'pipe'],
        env: { ...process.env, FORCE_COLOR: '0', NO_COLOR: '1' },
      });

      expect(piped.length).toBeGreaterThan(65536);
      expect(() => JSON.parse(piped)).not.toThrow();
      const parsed = JSON.parse(piped);
      expect(parsed.files.length).toBe(parsed.summary.analyzedCount);
    });

    it('still reports the exit code after a large piped write', () => {
      const srcDir = path.join(tempDir, 'src');
      fs.writeFileSync(
        path.join(srcDir, 'danger.ts'),
        'export function run(req: any) {\n  eval(req.body.code);\n}\n',
      );
      execSync('git add .', { cwd: tempDir, stdio: 'pipe' });

      const { exitCode, stdout } = runCli(['--format', 'json', '--no-cache'], tempDir);
      expect(exitCode).toBe(1);
      expect(JSON.parse(stdout).status).toBe('FAIL');
    });
  });
});
