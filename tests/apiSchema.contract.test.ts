/**
 * api-schema.json ↔ AnalysisResult
 *
 * docs/api-schema.json calls itself "versioned and stable", and third parties
 * are invited to validate against it. It had drifted: `health`, `failReasons`,
 * `gatedRiskScore` and `blockingSignalTypes` all shipped without ever being
 * added to it.
 *
 * These tests fail when the two diverge, in either direction.
 */

import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { execSync } from 'child_process';
import { analyze } from '../src/core/analyze';

const schema = JSON.parse(
  fs.readFileSync(path.join(__dirname, '..', 'docs', 'api-schema.json'), 'utf-8'),
);

/** A real analysis over a small repo, so we compare against actual output. */
async function realResult() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'diffesense-schema-'));
  try {
    execSync('git init', { cwd: dir, stdio: 'pipe' });
    execSync('git config user.email "t@t.t"', { cwd: dir, stdio: 'pipe' });
    execSync('git config user.name "T"', { cwd: dir, stdio: 'pipe' });

    const src = path.join(dir, 'src');
    fs.mkdirSync(src, { recursive: true });
    fs.writeFileSync(path.join(src, 'a.ts'), 'export const a = 1;\n');
    execSync('git add .', { cwd: dir, stdio: 'pipe' });
    execSync('git commit -m init', { cwd: dir, stdio: 'pipe' });

    fs.writeFileSync(
      path.join(src, 'a.ts'),
      `export async function a(url: string) {
  const res = await fetch(url);
  localStorage.setItem('a', String(res.status));
  return res;
}
`,
    );
    return await analyze({ cwd: dir, scope: 'working' });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe('api-schema.json stays in sync with AnalysisResult', () => {
  it('declares every required top-level field, and the result provides them', async () => {
    const result = await realResult();
    for (const field of schema.required as string[]) {
      expect(result, `result is missing schema-required "${field}"`).toHaveProperty(field);
    }
  });

  it('does not omit a top-level field the result actually returns', async () => {
    const result = await realResult();
    const documented = new Set(Object.keys(schema.properties));
    const undocumented = Object.keys(result).filter((k) => !documented.has(k));
    expect(undocumented, `undocumented in api-schema.json: ${undocumented.join(', ')}`).toEqual([]);
  });

  it('declares every required per-file field, and files provide them', async () => {
    const result = await realResult();
    expect(result.files.length).toBeGreaterThan(0);

    const required = schema.properties.files.items.required as string[];
    for (const file of result.files) {
      for (const field of required) {
        expect(file, `file ${file.path} is missing "${field}"`).toHaveProperty(field);
      }
    }
  });

  it('does not omit a per-file field the result actually returns', async () => {
    const result = await realResult();
    const documented = new Set(Object.keys(schema.properties.files.items.properties));
    const undocumented = Object.keys(result.files[0]).filter((k) => !documented.has(k));
    expect(
      undocumented,
      `undocumented file fields in api-schema.json: ${undocumented.join(', ')}`,
    ).toEqual([]);
  });

  it('documents the health status values the implementation can produce', async () => {
    const result = await realResult();
    expect(schema.properties.health.properties.status.enum).toContain(result.health.status);
  });
});
