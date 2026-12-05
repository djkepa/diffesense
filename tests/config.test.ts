import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import {
  parseConfig,
  formatValidationErrors,
  getDefaultConfig,
  DiffeSenseConfigSchema,
} from '../src/config/schema';
import { resolveConfig } from '../src/config/loader';
import { applyPolicyPack } from '../src/policy/packs/loader';

describe('Config Schema', () => {
  describe('parseConfig', () => {
    it('should parse valid minimal config', () => {
      const result = parseConfig({
        version: 1,
        profile: 'minimal',
      });

      expect(result.valid).toBe(true);
      expect(result.config?.profile).toBe('minimal');
      expect(result.errors).toHaveLength(0);
    });

    it('should parse valid full config', () => {
      const result = parseConfig({
        version: 1,
        profile: 'react',
        scope: {
          default: 'branch',
          base: 'main',
        },
        thresholds: {
          fail: 7.5,
          warn: 5.0,
        },
        topN: 5,
        contextLines: 10,
        ignore: ['**/dist/**', '**/*.lock'],
        actions: {
          mapping: [
            {
              pattern: '**/auth/**',
              commands: ['npm test -- auth'],
              reviewers: ['@security-team'],
            },
          ],
        },
        rules: [
          {
            id: 'custom-rule',
            when: { riskGte: 8.0 },
            then: { severity: 'blocker' },
          },
        ],
      });

      expect(result.valid).toBe(true);
      expect(result.config?.profile).toBe('react');
      expect(result.config?.thresholds?.fail).toBe(7.5);
      expect(result.config?.topN).toBe(5);
    });

    it('should reject invalid profile', () => {
      const result = parseConfig({
        profile: 'invalid-profile',
      });

      expect(result.valid).toBe(false);
      expect(result.errors.length).toBeGreaterThan(0);
      expect(result.errors[0].path).toContain('profile');
    });

    it('should reject invalid version', () => {
      const result = parseConfig({
        version: 99,
      });

      expect(result.valid).toBe(false);
      expect(result.errors.some((e) => e.path.includes('version'))).toBe(true);
    });

    it('should reject threshold out of range', () => {
      const result = parseConfig({
        thresholds: {
          fail: 15, // > 10
        },
      });

      expect(result.valid).toBe(false);
      expect(result.errors.some((e) => e.message.includes('10'))).toBe(true);
    });

    it('should accept ignore as array', () => {
      const result = parseConfig({
        ignore: ['**/dist/**', '**/*.lock'],
      });

      expect(result.valid).toBe(true);
    });

    it('should accept ignore as object', () => {
      const result = parseConfig({
        ignore: {
          patterns: ['**/dist/**'],
          includeTests: true,
        },
      });

      expect(result.valid).toBe(true);
    });

    it('should warn about deprecated fields', () => {
      const result = parseConfig({
        thresholds: {
          failAboveRisk: 7.0, // deprecated
        },
      });

      expect(result.valid).toBe(true);
      expect(result.warnings.length).toBeGreaterThan(0);
      expect(result.warnings[0]).toContain('deprecated');
    });

    it('should validate custom patterns', () => {
      const result = parseConfig({
        customPatterns: [
          {
            id: 'my-pattern',
            name: 'My Pattern',
            description: 'Detects something',
            match: 'myFunction\\(',
            category: 'side-effect',
            signalType: 'my-signal',
            weight: 0.5,
            signalClass: 'behavioral',
          },
        ],
      });

      expect(result.valid).toBe(true);
      expect(result.config?.customPatterns).toHaveLength(1);
    });

    it('should reject invalid custom pattern weight', () => {
      const result = parseConfig({
        customPatterns: [
          {
            id: 'my-pattern',
            name: 'My Pattern',
            description: 'Detects something',
            match: 'myFunction\\(',
            category: 'side-effect',
            signalType: 'my-signal',
            weight: 5, // > 1
            signalClass: 'behavioral',
          },
        ],
      });

      expect(result.valid).toBe(false);
    });

    it('should validate rules', () => {
      const result = parseConfig({
        rules: [
          {
            id: 'my-rule',
            description: 'My custom rule',
            when: {
              riskGte: 7.0,
              pathMatches: ['**/critical/**'],
              signalClasses: ['critical'],
            },
            then: {
              severity: 'blocker',
              actions: [
                {
                  type: 'review',
                  text: 'Request senior review',
                },
              ],
            },
          },
        ],
      });

      expect(result.valid).toBe(true);
      expect(result.config?.rules).toHaveLength(1);
    });

    it('should validate exceptions', () => {
      const result = parseConfig({
        exceptions: [
          {
            id: 'legacy-exception',
            paths: ['**/legacy/**'],
            until: '2026-12-31',
            reason: 'Legacy code migration',
          },
        ],
      });

      expect(result.valid).toBe(true);
      expect(result.config?.exceptions).toHaveLength(1);
    });
  });

  describe('getDefaultConfig', () => {
    it('should return valid default config', () => {
      const config = getDefaultConfig();

      expect(config.version).toBe(1);
      expect(config.profile).toBe('minimal');
      expect(config.contextLines).toBe(5);
    });
  });

  describe('formatValidationErrors', () => {
    it('should format errors nicely', () => {
      const result = parseConfig({
        profile: 'invalid',
        thresholds: { fail: 999 },
      });

      const formatted = formatValidationErrors(result);

      expect(formatted).toContain('Configuration errors');
      expect(formatted).toContain('profile');
    });

    it('should include warnings', () => {
      const result = parseConfig({
        thresholds: { failAboveRisk: 7.0 },
      });

      const formatted = formatValidationErrors(result);

      expect(formatted).toContain('Warning');
      expect(formatted).toContain('deprecated');
    });
  });

  describe('config file merging', () => {
    /**
     * mergeConfigs() in src/config/loader.ts handles an explicit list of
     * top-level keys and silently drops anything not listed. `policyPack`,
     * `detector`, `failOn` and `$schema` were all missing, so those settings
     * were parsed, validated, and then thrown away — `failOn.minHighestRisk`
     * in a config file had no effect at all.
     *
     * This test fails if a new top-level key is added to the schema without
     * being handled in mergeConfigs.
     */
    it('carries every top-level schema key through resolveConfig', () => {
      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'diffesense-merge-'));
      try {
        const configPath = path.join(tempDir, '.diffesense.yml');
        fs.writeFileSync(
          configPath,
          `version: 1
policyPack: enterprise
profile: react
detector: node
scope:
  base: develop
failOn:
  minHighestRisk: 6.5
  minBlockers: 2
  severityCounts:
    HIGH: 3
thresholds:
  fail: 7.0
output:
  topN: 9
topN: 9
contextLines: 3
ignore:
  patterns:
    - "**/legacy/**"
patterns:
  exclude:
    - vendor
actions:
  mapping:
    - pattern: "**/auth/**"
      reviewers: ["@sec"]
ownership:
  useCodeowners: true
customPatterns: []
rules: []
exceptions: []
`,
        );

        const { config } = resolveConfig({ cwd: tempDir });

        // Every key the schema accepts must survive the merge.
        const schemaKeys = Object.keys(DiffeSenseConfigSchema.shape).filter((k) => k !== '$schema');
        const dropped = schemaKeys.filter(
          (k) => (config as Record<string, unknown>)[k] === undefined,
        );
        expect(dropped, `mergeConfigs drops: ${dropped.join(', ')}`).toEqual([]);
      } finally {
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
    });

    it('applies failOn from the config file', () => {
      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'diffesense-failon-'));
      try {
        fs.writeFileSync(
          path.join(tempDir, '.diffesense.yml'),
          'version: 1\nfailOn:\n  minHighestRisk: 2.5\n  severityCounts:\n    HIGH: 4\n',
        );

        const { config } = resolveConfig({ cwd: tempDir });
        expect(config.failOn?.minHighestRisk).toBe(2.5);

        const { effectiveConfig } = applyPolicyPack(undefined, config);
        expect(effectiveConfig.failThreshold).toBe(2.5);
        expect(effectiveConfig.severityCounts.HIGH).toBe(4);
      } finally {
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
    });

    it('honours policyPack declared in the config file', () => {
      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'diffesense-pack-'));
      try {
        fs.writeFileSync(
          path.join(tempDir, '.diffesense.yml'),
          'version: 1\npolicyPack: enterprise\n',
        );

        const { config } = resolveConfig({ cwd: tempDir });
        const { pack } = applyPolicyPack(undefined, config);
        expect(pack.name).toBe('enterprise');
      } finally {
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
    });

    it('lets a CLI pack flag win over the config file', () => {
      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'diffesense-pack2-'));
      try {
        fs.writeFileSync(
          path.join(tempDir, '.diffesense.yml'),
          'version: 1\npolicyPack: enterprise\n',
        );

        const { config } = resolveConfig({ cwd: tempDir });
        const { pack } = applyPolicyPack('oss', config);
        expect(pack.name).toBe('oss');
      } finally {
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
    });
  });
});
