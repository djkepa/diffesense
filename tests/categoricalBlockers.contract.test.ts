/**
 * Categorical security blockers contract
 *
 * The problem these tests lock down: risk scoring is arithmetic, and
 * arithmetic thresholds cannot catch categorical risk.
 *
 * A file containing `eval(req.query.cb)`, a shell command built from request
 * data and an XSS sink scored 7.6 raw / 5.6 gated. Every policy pack fails at
 * 7.5 or higher *on the gated score*, so DiffeSense printed `HIGH 7.6/10`
 * beside `PASS — No blocking issues found` and exited 0. Detection was
 * correct; nothing acted on it.
 *
 * The counter-risk is over-blocking. Escalation must stay narrow:
 * - only high-confidence signals,
 * - only patterns that are defects in themselves,
 * - never on a match inside a string literal or comment,
 * - and it must be possible to turn off.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { execSync } from 'child_process';
import { analyze } from '../src/core/analyze';
import {
  TIER1_CATEGORICAL_BLOCKERS,
  TIER2_CATEGORICAL_BLOCKERS,
  CRITICAL_SIGNAL_RULE_ID,
  resolveCategoricalBlockers,
} from '../src/policy/criticalSignals';
import { startupPack, enterprisePack, ossPack } from '../src/policy/packs/index';
import { evaluateSeverityCountPolicy } from '../src/policy/packs/loader';

describe('Categorical security blockers', () => {
  let tempDir: string;

  /** Commit a baseline file, then replace it with `after`. Returns its path. */
  function changeFile(relPath: string, before: string, after: string): string {
    const full = path.join(tempDir, relPath);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, before);
    execSync('git add .', { cwd: tempDir, stdio: 'pipe' });
    execSync('git commit -m "baseline"', { cwd: tempDir, stdio: 'pipe' });
    fs.writeFileSync(full, after);
    return relPath;
  }

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'diffesense-categorical-'));
    execSync('git init', { cwd: tempDir, stdio: 'pipe' });
    execSync('git config user.email "test@test.com"', { cwd: tempDir, stdio: 'pipe' });
    execSync('git config user.name "Test"', { cwd: tempDir, stdio: 'pipe' });
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  describe('blocks what must never merge', () => {
    it('blocks eval() on request data despite a sub-threshold score', async () => {
      changeFile(
        'src/api/handler.ts',
        'export function handle(req: any) {\n  return req.query;\n}\n',
        `export function handle(req: any) {
  return eval(req.query.expr);
}
`,
      );

      const result = await analyze({ cwd: tempDir, scope: 'working' });
      const file = result.files.find((f) => f.path.endsWith('handler.ts'))!;

      // The whole point: the gated score is nowhere near any pack threshold,
      // and it blocks anyway.
      expect(file.gatedRiskScore).toBeLessThan(7.5);
      expect(result.exitCode).toBe(1);
      expect(result.evaluation!.blockers.map((b) => b.ruleId)).toContain(CRITICAL_SIGNAL_RULE_ID);
    });

    it('blocks on every policy pack, not just the strict one', async () => {
      changeFile(
        'src/api/handler.ts',
        'export function handle(req: any) {\n  return req.query;\n}\n',
        `export function handle(req: any) {
  return eval(req.query.expr);
}
`,
      );

      for (const pack of [startupPack, enterprisePack, ossPack]) {
        const result = await analyze({
          cwd: tempDir,
          scope: 'working',
          categoricalBlockers: pack.failOn.categoricalBlockers,
        });
        expect(result.exitCode, `${pack.name} must block eval()`).toBe(1);
      }
    });

    it('explains the failure in failReasons', async () => {
      changeFile(
        'src/api/handler.ts',
        'export const noop = 1;\n',
        'export function run(req: any) {\n  eval(req.body.code);\n}\n',
      );

      const result = await analyze({ cwd: tempDir, scope: 'working' });
      expect(result.failReasons.length).toBeGreaterThan(0);
      expect(result.failReasons.join('\n')).toContain(CRITICAL_SIGNAL_RULE_ID);
    });
  });

  describe('does not block what is merely sensitive', () => {
    it('does not block an ordinary auth-file change', async () => {
      changeFile(
        'src/auth/session.ts',
        `export function createSession(userId: string) {
  return { userId, createdAt: Date.now() };
}
`,
        `export function createSession(userId: string, ttlMs = 3600000) {
  return { userId, createdAt: Date.now(), expiresAt: Date.now() + ttlMs };
}
`,
      );

      const result = await analyze({ cwd: tempDir, scope: 'working' });
      // Sensitivity is not a defect. Blocking every touch of auth/ is exactly
      // the noise the confidence gate exists to avoid.
      expect(result.exitCode).toBe(0);
    });

    it('does not block a hardcoded shell command with no user input', async () => {
      changeFile(
        'src/util/git.ts',
        'export const sha = "";\n',
        `import { execSync } from 'child_process';
export function headSha(): string {
  return execSync('git rev-parse HEAD', { encoding: 'utf-8' }).trim();
}
`,
      );

      const result = await analyze({ cwd: tempDir, scope: 'working' });
      const file = result.files.find((f) => f.path.endsWith('git.ts'))!;

      // sec-command-injection is only high confidence when the detector saw
      // interpolated user input, so it stays advisory here.
      expect(file.signalTypes).toContain('sec-command-injection');
      expect(file.blockingSignalTypes).not.toContain('sec-command-injection');
      expect(result.exitCode).toBe(0);
    });

    it('does not block on a dangerous pattern inside a string literal', async () => {
      changeFile(
        'src/output/messages.ts',
        'export const messages = {};\n',
        `export const messages = {
  evalWarning: 'eval() or new Function() executes arbitrary code',
  shellWarning: 'never build a shell command from user input',
};
`,
      );

      const result = await analyze({ cwd: tempDir, scope: 'working' });
      const file = result.files.find((f) => f.path.endsWith('messages.ts'))!;

      // This is what made DiffeSense fail its own build: signalDescriptions.ts
      // documents these patterns in plain strings.
      expect(file.blockingSignalTypes).not.toContain('sec-eval');
      expect(result.exitCode).toBe(0);
    });

    it('does not block on a dangerous pattern inside a comment', async () => {
      changeFile(
        'src/util/notes.ts',
        'export const x = 1;\n',
        `// Do not use eval( ) here — it was removed in v2.
/* Previously: eval(input) */
export const x = 2;
`,
      );

      const result = await analyze({ cwd: tempDir, scope: 'working' });
      const file = result.files.find((f) => f.path.endsWith('notes.ts'))!;
      expect(file.blockingSignalTypes).not.toContain('sec-eval');
      expect(result.exitCode).toBe(0);
    });
  });

  describe('is configurable', () => {
    it('can be disabled with an empty list', async () => {
      changeFile(
        'src/api/handler.ts',
        'export const noop = 1;\n',
        'export function run(req: any) {\n  eval(req.body.code);\n}\n',
      );

      const result = await analyze({ cwd: tempDir, scope: 'working', categoricalBlockers: [] });
      expect(result.exitCode).toBe(0);
    });

    it('respects a config override over the pack default', () => {
      expect(resolveCategoricalBlockers(TIER1_CATEGORICAL_BLOCKERS, [])).toEqual([]);
      expect(resolveCategoricalBlockers(TIER1_CATEGORICAL_BLOCKERS, ['sec-custom'])).toEqual([
        'sec-custom',
      ]);
      expect(resolveCategoricalBlockers(TIER1_CATEGORICAL_BLOCKERS, undefined)).toEqual([
        ...TIER1_CATEGORICAL_BLOCKERS,
      ]);
    });
  });

  describe('pack tiers', () => {
    it('gives every pack the Tier 1 list', () => {
      for (const pack of [startupPack, enterprisePack, ossPack]) {
        for (const id of TIER1_CATEGORICAL_BLOCKERS) {
          expect(pack.failOn.categoricalBlockers, `${pack.name} is missing ${id}`).toContain(id);
        }
      }
    });

    it('gives Tier 2 to enterprise only', () => {
      for (const id of TIER2_CATEGORICAL_BLOCKERS) {
        expect(enterprisePack.failOn.categoricalBlockers).toContain(id);
        expect(startupPack.failOn.categoricalBlockers).not.toContain(id);
        expect(ossPack.failOn.categoricalBlockers).not.toContain(id);
      }
    });

    it('keeps sensitivity signals out of every tier', () => {
      // These mark code as worth reviewing, not as defective.
      const sensitivity = [
        'auth-boundary',
        'payment-logic',
        'session-management',
        'token-handling',
        'security-sensitive',
      ];
      const all = [...TIER1_CATEGORICAL_BLOCKERS, ...TIER2_CATEGORICAL_BLOCKERS];
      for (const id of sensitivity) {
        expect(all, `${id} must not be a categorical blocker`).not.toContain(id);
      }
    });
  });
});

describe('Aggregate severity-count policy', () => {
  it('fails at the declared count, inclusively', () => {
    const counts = { CRITICAL: 0, HIGH: 2, MED: 0, LOW: 0 };
    expect(evaluateSeverityCountPolicy({ HIGH: 2 }, counts).shouldFail).toBe(true);
    expect(evaluateSeverityCountPolicy({ HIGH: 3 }, counts).shouldFail).toBe(false);
  });

  it('ignores levels the policy does not declare', () => {
    const counts = { CRITICAL: 0, HIGH: 5, MED: 9, LOW: 20 };
    expect(evaluateSeverityCountPolicy({ CRITICAL: 1 }, counts).shouldFail).toBe(false);
  });

  it('explains which level tripped', () => {
    const counts = { CRITICAL: 1, HIGH: 0, MED: 0, LOW: 0 };
    const { reasons } = evaluateSeverityCountPolicy({ CRITICAL: 1 }, counts);
    expect(reasons).toHaveLength(1);
    expect(reasons[0]).toContain('CRITICAL');
    expect(reasons[0]).toContain('gated score');
  });

  it('passes when nothing reaches a declared limit', () => {
    const counts = { CRITICAL: 0, HIGH: 1, MED: 3, LOW: 0 };
    const result = evaluateSeverityCountPolicy({ CRITICAL: 1, HIGH: 2 }, counts);
    expect(result.shouldFail).toBe(false);
    expect(result.reasons).toEqual([]);
  });
});
