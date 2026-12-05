#!/usr/bin/env node

import { Command } from 'commander';
import chalk from 'chalk';
import * as fs from 'fs';
import * as path from 'path';
import {
  isGitRepo,
  DiffScope,
  autoDetectScope,
  hasStagedChanges,
  hasWorkingChanges,
  getGitRoot,
  getRelativePathFromGitRoot,
} from '../git/diff';
import { analyze } from '../core/analyze';
import { formatConsoleOutput } from '../output/formatters/dsConsole';
import { formatMarkdownOutput } from '../output/formatters/dsMarkdown';
import { formatJsonOutput } from '../output/formatters/dsJson';
import { DetectorProfile } from '../signals';
import { VERSION } from '../version';
import {
  PolicyPackName,
  isValidPolicyPack,
  getAvailablePolicyPacks,
  getPolicyPack,
} from '../policy/packs';
import { applyPolicyPack } from '../policy/packs/loader';
import { createCache, buildCacheKeyComponents } from '../cache';
import { findConfigFile, resolveConfig } from '../config/loader';
import {
  addSuppression,
  removeSuppression,
  listSuppressions,
  cleanExpiredSuppressions,
  getSuppressionsHash,
  isExpired,
  SuppressionScope,
} from '../core/suppressions';

/**
 * Output formats whose stdout must stay machine-parseable.
 *
 * Nothing but the formatted payload may be written to stdout for these.
 * Progress and diagnostic messages go to stderr via logDiagnostic().
 */
const MACHINE_READABLE_FORMATS = new Set(['json', 'markdown']);

function isMachineReadableFormat(format: string): boolean {
  return MACHINE_READABLE_FORMATS.has(format);
}

/**
 * Write a progress/diagnostic line to stderr.
 *
 * These are diagnostics, not results, so they belong on stderr regardless of
 * format. Terminals still show them; `dsense --format json > out.json` does not.
 */
function logDiagnostic(message: string): void {
  process.stderr.write(`${message}\n`);
}

/**
 * Write the final payload to stdout and set the exit code.
 *
 * Deliberately does NOT call process.exit(). When stdout is a pipe, writes are
 * asynchronous, and process.exit() tears the process down before the pipe
 * drains — `dsense --format json | jq` was silently truncated at the 64 KB
 * pipe buffer, producing invalid JSON on any non-trivial repository. (Shell
 * redirection to a file happened to work, which is why it went unnoticed.)
 *
 * Setting `process.exitCode` instead lets Node flush stdout and exit on its
 * own once the event loop drains, which preserves both the full payload and
 * the exit code that CI gates on.
 */
function writeOutputAndSetExitCode(output: string, exitCode: number): void {
  process.exitCode = exitCode;
  if (output) {
    process.stdout.write(`${output}\n`);
  }
}

const program = new Command();

program
  .name('dsense')
  .description('DiffeSense - Framework-agnostic JavaScript/TypeScript change-risk engine')
  .version(VERSION)
  .option(
    '-s, --scope <mode>',
    'Analysis scope: branch|staged|working|commit|range (default: auto-detect)',
  )
  .option('-b, --base <branch>', 'Base branch for comparison')
  .option('-r, --range <range>', 'Git commit range (e.g. HEAD~5..HEAD or abc123..def456)')
  .option('--commit <sha>', 'Analyze specific commit (e.g. HEAD or abc123)')
  .option('-p, --profile <name>', 'Profile: minimal|strict|react|vue|angular|backend')
  .option('--policy-pack <name>', 'Policy pack: enterprise|startup|oss (default: startup)')
  .option(
    '-d, --detector <type>',
    'Detector: auto|generic|react|vue|angular|node|svelte|ssr',
    'auto',
  )
  .option('-f, --format <type>', 'Output format: console|markdown|json', 'console')
  .option('-c, --config <path>', 'Path to config file')
  .option('-t, --threshold <n>', 'Override fail threshold (0-10)', parseFloat)
  .option('-n, --top <n>', 'Show top N issues (default: 5)', parseInt)
  .option('--show-all', 'Show all issues (not just top N)')
  .option('--no-blast-radius', 'Skip blast radius calculation (faster)')
  .option('-q, --quiet', 'Only output on issues')
  .option('--all', 'Analyze all files (not just changed)')
  .option('--include-tests', 'Include test files in analysis')
  .option('--include-config', 'Include config files in analysis')
  .option('--context <n>', 'Context lines around changes (default: 5)', parseInt)
  .option('--no-diff-focus', 'Analyze entire files, not just changed lines')
  .option('--no-class-scoring', 'Use simple scoring instead of class-based')
  .option('--determinism-check', 'Output input/output hashes for determinism verification')
  .option('--explain-ignore', 'Explain why files are ignored')
  .option('--details', 'Show detailed analysis with evidence and breakdown')
  .option('--verbose', 'Show analysis diagnostics: health, warnings grouped by phase, file counts')
  .option('--cache', 'Enable result caching (default: true)')
  .option('--no-cache', 'Disable result caching')
  .option('--clear-cache', 'Clear cache before running')
  .action(async (options) => {
    try {
      await runAnalysis(options);
    } catch (error) {
      console.error(chalk.red('Error:'), error instanceof Error ? error.message : error);
      process.exit(2);
    }
  });

program
  .command('init')
  .description('Create .diffesense.yml config file')
  .option('-p, --profile <name>', 'Base profile', 'minimal')
  .option('--pack <name>', 'Policy pack: enterprise|startup|oss', 'startup')
  .option('--json', 'Create JSON config instead of YAML')
  .option('--force', 'Overwrite existing config')
  .action((options) => {
    const ext = options.json ? '.json' : '.yml';
    const configPath = path.join(process.cwd(), `.diffesense${ext}`);

    if (fs.existsSync(configPath) && !options.force) {
      console.error(chalk.yellow('Config file already exists. Use --force to overwrite.'));
      process.exit(1);
    }

    const profile = options.profile || 'minimal';
    const policyPack = options.pack || 'startup';

    if (options.json) {
      const jsonConfig = {
        // No $schema: there is no hosted config schema to point at yet.
        // A dangling URL makes editors report a fetch error on every open.
        policyPack,
        detector: 'auto',
        failOn: {
          minHighestRisk: policyPack === 'enterprise' ? 7.5 : policyPack === 'startup' ? 8.8 : 9.2,
          minBlockers: 1,
        },
        output: {
          format: 'console',
          topN: policyPack === 'enterprise' ? 15 : 10,
          details: policyPack === 'enterprise',
        },
        scope: {
          mode: 'auto',
        },
      };
      fs.writeFileSync(configPath, JSON.stringify(jsonConfig, null, 2));
      console.log(chalk.green(`✓ Created .diffesense.json with policy pack: ${policyPack}`));
    } else {
      const configContent = `# DiffeSense Configuration
# Framework-agnostic JavaScript/TypeScript change-risk engine
version: 1

# Policy pack: enterprise | startup | oss
# - enterprise: Strict CI gating for quality/security
# - startup: Pragmatic, catches big risks without noise
# - oss: Open-source friendly, focus on supply-chain
policyPack: ${policyPack}

# Base profile: minimal | strict | react | vue | angular | backend
profile: ${profile}

# Detector: auto | generic | react | vue | angular | node | svelte | ssr
detector: auto

# Scope defaults
scope:
  mode: auto
  base: main

# Fail conditions (overrides policy pack defaults)
# failOn:
#   minHighestRisk: 8.0
#   minBlockers: 1
#   severityCounts:
#     CRITICAL: 1
#     HIGH: 2

# Output settings
# output:
#   format: console
#   topN: 10
#   details: false

# Custom ignore patterns (extend defaults)
# ignore:
#   patterns:
#     - "**/legacy/**"
#     - "**/vendor/**"

# Action mappings (glob -> commands/reviewers)
# actions:
#   mapping:
#     - pattern: "**/auth/**"
#       commands:
#         - "npm test -- --grep auth"
#       reviewers:
#         - "@security-team"

# Temporary exceptions
# exceptions:
#   - id: legacy-migration
#     until: "2026-06-01"
#     paths: ["src/legacy/**"]
#     reason: "Legacy code migration in progress"
`;

      fs.writeFileSync(configPath, configContent);
      console.log(chalk.green(`✓ Created .diffesense.yml with policy pack: ${policyPack}`));
    }

    console.log('');
    console.log(chalk.dim('Quick start:'));
    console.log(
      chalk.cyan('  dsense                              ') + chalk.dim('# auto-detect changes'),
    );
    console.log(
      chalk.cyan('  dsense --policy-pack enterprise     ') + chalk.dim('# strict CI mode'),
    );
    console.log(
      chalk.cyan('  dsense --format markdown            ') + chalk.dim('# PR comment format'),
    );
  });

program
  .command('check')
  .description('Validate config file (alias for: config check)')
  .option('-c, --config <path>', 'Path to config file')
  .action((options) => {
    runConfigCheck(options.config);
  });

const configCmd = program.command('config').description('Configuration management commands');

configCmd
  .command('check')
  .description('Validate config file')
  .option('-c, --config <path>', 'Path to config file')
  .action((options) => {
    runConfigCheck(options.config);
  });

configCmd
  .command('print')
  .description('Print effective configuration')
  .option('-c, --config <path>', 'Path to config file')
  .option('--summary', 'Print short summary instead of full config')
  .action((options) => {
    runConfigPrint(options.config, options.summary);
  });

configCmd
  .command('init')
  .description('Create .diffesense.yml config file')
  .option('-p, --profile <name>', 'Base profile', 'minimal')
  .option('--force', 'Overwrite existing config')
  .action((options) => {
    runConfigInit(options.profile, options.force);
  });

const ciCmd = program.command('ci').description('CI/CD integration commands');

ciCmd
  .command('github')
  .description('Generate GitHub Actions workflow')
  .option('--simple', 'Generate simple version (minimal setup)')
  .option('-o, --output <path>', 'Output path', '.github/workflows/diffesense.yml')
  .action((options) => {
    runCiGitHub(options.simple, options.output);
  });

ciCmd
  .command('gitlab')
  .description('Generate GitLab CI job')
  .option('--simple', 'Generate simple version (minimal setup)')
  .option('-o, --output <path>', 'Output path (or "stdout" to print)')
  .action((options) => {
    runCiGitLab(options.simple, options.output);
  });

program
  .command('doctor')
  .description('Check environment and configuration')
  .action(() => {
    runDoctor();
  });

const cacheCmd = program.command('cache').description('Cache management commands');

cacheCmd
  .command('stats')
  .description('Show cache statistics')
  .action(() => {
    const cache = createCache(process.cwd());
    const stats = cache.getStats();

    console.log(chalk.bold('Cache Statistics'));
    console.log('================\n');
    console.log(`  Entries:    ${stats.entries}`);
    console.log(`  Size:       ${formatBytes(stats.sizeBytes)}`);
    console.log(`  Cache dir:  ${cache.getCacheDir()}`);
    console.log(`  Enabled:    ${cache.isEnabled() ? 'Yes' : 'No'}`);
  });

cacheCmd
  .command('clear')
  .description('Clear all cache entries')
  .action(() => {
    const cache = createCache(process.cwd());
    const cleared = cache.clear();
    console.log(chalk.green(`✓ Cleared ${cleared} cache entries`));
  });

cacheCmd
  .command('cleanup')
  .description('Remove expired cache entries')
  .action(() => {
    const cache = createCache(process.cwd());
    const removed = cache.cleanup();
    console.log(chalk.green(`✓ Removed ${removed} expired entries`));
  });

function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
}

program
  .command('packs')
  .description('List available policy packs')
  .option('--verbose', 'Show detailed configuration for each pack')
  .action((options) => {
    const showDetails = options.verbose === true;

    console.log(chalk.bold('Available Policy Packs'));
    console.log('=======================\n');

    for (const packName of getAvailablePolicyPacks()) {
      const pack = getPolicyPack(packName);
      const isDefault = packName === 'startup';

      console.log(
        chalk.cyan.bold(packName.toUpperCase()) + (isDefault ? chalk.dim(' (default)') : ''),
      );
      console.log(chalk.dim(`  ${pack.description}`));

      if (showDetails) {
        console.log('');
        console.log('  Fail conditions:');
        console.log(`    • Highest risk >= ${pack.failOn.minHighestRisk}`);
        console.log(`    • Blockers >= ${pack.failOn.minBlockers}`);
        if (pack.failOn.severityCounts.CRITICAL) {
          console.log(`    • CRITICAL files >= ${pack.failOn.severityCounts.CRITICAL}`);
        }
        if (pack.failOn.severityCounts.HIGH) {
          console.log(`    • HIGH files >= ${pack.failOn.severityCounts.HIGH}`);
        }

        console.log('');
        console.log('  Category weights:');
        for (const [cat, weight] of Object.entries(pack.weights)) {
          const indicator =
            weight > 1 ? chalk.green('↑') : weight < 1 ? chalk.yellow('↓') : chalk.dim('→');
          const weightColor = weight > 1 ? chalk.green : weight < 1 ? chalk.yellow : chalk.dim;
          console.log(`    ${indicator} ${cat}: ${weightColor(weight.toFixed(1))}`);
        }

        console.log('');
        console.log('  Defaults:');
        console.log(`    • topN: ${pack.defaults.topN}`);
        console.log(`    • details: ${pack.defaults.details}`);
      }
      console.log('');
    }

    console.log(chalk.dim('Usage:'));
    console.log(chalk.cyan('  dsense --policy-pack enterprise'));
    console.log(chalk.cyan('  dsense init --pack oss'));
  });

const suppressCmd = program.command('suppress').description('Manage signal suppressions');

suppressCmd
  .command('add <signalId>')
  .description('Suppress a signal (e.g., "dsense suppress add sec-xss-innerHTML")')
  .option('-f, --file <glob>', 'File glob pattern to limit suppression')
  .option('-r, --reason <text>', 'Reason for suppression (required for security signals)')
  .option('-e, --expires-in <duration>', 'Expiration duration (e.g., 7d, 30d, 2w)')
  .option('--scope <scope>', 'Scope: local (default) or global', 'local')
  .option('--force', 'Force update existing suppression')
  .action((signalId: string, options) => {
    const cwd = process.cwd();
    const result = addSuppression(cwd, {
      signalId,
      fileGlob: options.file,
      reason: options.reason,
      expiresIn: options.expiresIn,
      scope: options.scope as SuppressionScope,
      force: options.force,
    });

    if (result.success) {
      console.log(chalk.green('✓ ' + result.message));
    } else {
      console.log(chalk.red('✗ ' + result.message));
      process.exit(1);
    }
  });

suppressCmd
  .command('remove <signalId>')
  .description('Remove a suppression')
  .option('-f, --file <glob>', 'File glob pattern')
  .option('--scope <scope>', 'Scope: local (default) or global', 'local')
  .action((signalId: string, options) => {
    const cwd = process.cwd();
    const result = removeSuppression(cwd, {
      signalId,
      fileGlob: options.file,
      scope: options.scope as SuppressionScope,
    });

    if (result.success) {
      console.log(chalk.green('✓ ' + result.message));
    } else {
      console.log(chalk.red('✗ ' + result.message));
      process.exit(1);
    }
  });

suppressCmd
  .command('list')
  .description('List all suppressions')
  .option('--scope <scope>', 'Filter by scope: local or global')
  .action((options) => {
    const cwd = process.cwd();
    const { local, global, expired } = listSuppressions(
      cwd,
      options.scope as SuppressionScope | undefined,
    );

    console.log(chalk.bold('Suppressions'));
    console.log('============\n');

    if (local.length > 0) {
      console.log(chalk.cyan.bold('Local (.diffesense/suppressions.json)'));
      for (const entry of local) {
        const expiredTag = isExpired(entry) ? chalk.red(' [EXPIRED]') : '';
        const expiresInfo = entry.expiresAt
          ? chalk.dim(` (expires: ${new Date(entry.expiresAt).toLocaleDateString()})`)
          : chalk.dim(' (no expiration)');

        console.log(`  ${chalk.white(entry.signalId)}${expiredTag}${expiresInfo}`);
        if (entry.fileGlob) {
          console.log(chalk.dim(`    File: ${entry.fileGlob}`));
        }
        if (entry.reason) {
          console.log(chalk.dim(`    Reason: ${entry.reason}`));
        }
      }
      console.log('');
    }

    if (global.length > 0) {
      console.log(chalk.cyan.bold('Global (~/.config/diffesense/suppressions.json)'));
      for (const entry of global) {
        const expiredTag = isExpired(entry) ? chalk.red(' [EXPIRED]') : '';
        const expiresInfo = entry.expiresAt
          ? chalk.dim(` (expires: ${new Date(entry.expiresAt).toLocaleDateString()})`)
          : chalk.dim(' (no expiration)');

        console.log(`  ${chalk.white(entry.signalId)}${expiredTag}${expiresInfo}`);
        if (entry.fileGlob) {
          console.log(chalk.dim(`    File: ${entry.fileGlob}`));
        }
        if (entry.reason) {
          console.log(chalk.dim(`    Reason: ${entry.reason}`));
        }
      }
      console.log('');
    }

    if (local.length === 0 && global.length === 0) {
      console.log(chalk.dim('No suppressions configured.'));
      console.log('');
    }

    if (expired.length > 0) {
      console.log(chalk.yellow(`${expired.length} expired suppression(s) found.`));
      console.log(chalk.dim('Run "dsense suppress clean" to remove them.'));
    }
  });

suppressCmd
  .command('clean')
  .description('Remove expired suppressions')
  .option('--scope <scope>', 'Scope: local, global, or both (default)')
  .action((options) => {
    const cwd = process.cwd();
    const result = cleanExpiredSuppressions(cwd, options.scope as SuppressionScope | undefined);
    console.log(chalk.green('✓ ' + result.message));
  });

program.parse();

/**
 * Run doctor command - verify environment
 */
function runDoctor(): void {
  const { execSync } = require('child_process');
  const cwd = process.cwd();
  let allGood = true;

  console.log(chalk.bold('DiffeSense Doctor'));
  console.log('=================');
  console.log('');

  console.log('Checking git...');
  try {
    const gitVersion = execSync('git --version', { encoding: 'utf-8' }).trim();
    console.log(chalk.green(`  ✓ ${gitVersion}`));
  } catch {
    console.log(chalk.red('  ✗ Git not found'));
    allGood = false;
  }

  console.log('Checking git repository...');
  if (isGitRepo(cwd)) {
    console.log(chalk.green('  ✓ In a git repository'));

    try {
      const branch = execSync('git rev-parse --abbrev-ref HEAD', {
        cwd,
        encoding: 'utf-8',
      }).trim();
      console.log(chalk.green(`  ✓ Current branch: ${branch}`));
    } catch {
      console.log(chalk.yellow('  ⚠ Could not determine current branch'));
    }

    try {
      execSync('git rev-parse HEAD', { cwd, encoding: 'utf-8' });
      console.log(chalk.green('  ✓ Repository has commits'));
    } catch {
      console.log(chalk.yellow('  ⚠ Repository has no commits yet'));
    }
  } else {
    console.log(chalk.red('  ✗ Not in a git repository'));
    allGood = false;
  }

  console.log('Checking configuration...');
  const { findConfigFile } = require('../config/loader');
  const configPath = findConfigFile(cwd);
  if (configPath) {
    console.log(chalk.green(`  ✓ Config found: ${path.relative(cwd, configPath)}`));

    const { loadConfigFile } = require('../config');
    const result = loadConfigFile(configPath);
    if (result.valid) {
      console.log(chalk.green('  ✓ Config is valid'));
      if (result.warnings.length > 0) {
        for (const warn of result.warnings) {
          console.log(chalk.yellow(`  ⚠ ${warn}`));
        }
      }
    } else {
      console.log(chalk.red('  ✗ Config has errors'));
      allGood = false;
    }
  } else {
    console.log(chalk.yellow('  ⚠ No config file (using defaults)'));
    console.log(chalk.gray('    Run `dsense init` to create one'));
  }

  console.log('Checking Node.js...');
  const nodeVersion = process.version;
  const major = parseInt(nodeVersion.slice(1).split('.')[0], 10);
  if (major >= 18) {
    console.log(chalk.green(`  ✓ Node.js ${nodeVersion}`));
  } else {
    console.log(chalk.yellow(`  ⚠ Node.js ${nodeVersion} (recommend v18+)`));
  }

  console.log('Checking package manager...');
  const { detectPackageManager } = require('../core/testRunner');
  const pm = detectPackageManager(cwd);
  console.log(chalk.green(`  ✓ Detected: ${pm}`));

  console.log('Checking test framework...');
  const { detectTestFramework } = require('../core/testRunner');
  const tf = detectTestFramework(cwd);
  if (tf !== 'unknown') {
    console.log(chalk.green(`  ✓ Detected: ${tf}`));
  } else {
    console.log(chalk.yellow('  ⚠ No test framework detected'));
  }

  console.log('');
  if (allGood) {
    console.log(chalk.green.bold('✓ All checks passed!'));
    console.log(chalk.gray('  Run `dsense` to analyze your changes.'));
  } else {
    console.log(chalk.red.bold('✗ Some checks failed'));
    console.log(chalk.gray('  Fix the issues above and run `dsense doctor` again.'));
    process.exit(1);
  }
}

/**
 * Run config check command
 */
function runConfigCheck(configPath?: string): void {
  const { loadConfigFile, formatValidationErrors } = require('../config');
  const { findConfigFile } = require('../config/loader');
  const cwd = process.cwd();

  const targetPath = configPath
    ? path.isAbsolute(configPath)
      ? configPath
      : path.join(cwd, configPath)
    : findConfigFile(cwd);

  if (!targetPath) {
    console.error(chalk.red('No config file found'));
    console.log(chalk.gray('Run `dsense init` to create one'));
    process.exit(2);
  }

  if (!fs.existsSync(targetPath)) {
    console.error(chalk.red(`Config file not found: ${targetPath}`));
    process.exit(2);
  }

  const result = loadConfigFile(targetPath);

  if (result.valid) {
    console.log(chalk.green('✓ Config file is valid'));
    console.log(chalk.gray(`  ${targetPath}`));

    if (result.warnings.length > 0) {
      console.log('');
      console.log(chalk.yellow('Warnings:'));
      for (const warn of result.warnings) {
        console.log(chalk.yellow(`  ⚠ ${warn}`));
      }
    }
  } else {
    console.error(chalk.red('✗ Config file has errors:'));
    console.log(formatValidationErrors(result));
    process.exit(2);
  }
}

/**
 * Run config print command
 */
function runConfigPrint(configPath?: string, summary?: boolean): void {
  const { resolveConfig, printEffectiveConfig } = require('../config');
  const { printConfigSummary } = require('../config/loader');

  const { config, source, warnings } = resolveConfig({
    configPath,
    cwd: process.cwd(),
  });

  if (summary) {
    console.log(printConfigSummary(config, source));
  } else {
    console.log(printEffectiveConfig(config, source));
  }

  if (warnings.length > 0) {
    console.log('');
    console.log(chalk.yellow('Warnings:'));
    for (const warn of warnings) {
      console.log(chalk.yellow(`  ⚠ ${warn}`));
    }
  }
}

/**
 * Run config init command
 */
function runConfigInit(profile: string, force: boolean): void {
  const configPath = path.join(process.cwd(), '.diffesense.yml');

  if (fs.existsSync(configPath) && !force) {
    console.error(chalk.yellow('Config file already exists. Use --force to overwrite.'));
    process.exit(1);
  }

  const configContent = `# DiffeSense Configuration
# Framework-agnostic JavaScript/TypeScript change-risk engine
version: 1

# Base profile: minimal | strict | react | vue | angular | backend
profile: ${profile}

# Scope defaults
scope:
  default: branch
  base: main

# Context lines around changes for analysis (default: 5)
# contextLines: 5

# Threshold overrides
# thresholds:
#   fail: 7.0
#   warn: 5.0

# Top N issues to show (default: 5)
# topN: 5

# Ignore patterns (extend defaults)
# ignore:
#   - "**/legacy/**"
#   - "**/vendor/**"

# Action mappings (glob -> commands/reviewers)
# actions:
#   mapping:
#     - pattern: "**/auth/**"
#       commands:
#         - "npm test -- --grep auth"
#       reviewers:
#         - "@security-team"
#     - pattern: "**/payments/**"
#       commands:
#         - "npm test -- --grep payment"
#       reviewers:
#         - "@payments-team"

# CODEOWNERS integration (v1.1)
# ownership:
#   useCodeowners: true
#   escalateIfRiskAbove: 7.5

# Custom detection patterns
# customPatterns:
#   - id: my-pattern
#     name: My Custom Pattern
#     description: Detects something specific
#     match: "mySpecificFunction\\\\("
#     category: side-effect
#     signalType: my-custom-signal
#     weight: 0.5
#     signalClass: behavioral

# Custom rules (extend profile rules)
# rules:
#   - id: custom-rule
#     when:
#       riskGte: 7.0
#       pathMatches: ["src/critical/**"]
#       signalTypes: ["auth-boundary"]
#     then:
#       severity: blocker
#       actions:
#         - type: review
#           text: "This file requires senior review"

# Temporary exceptions
# exceptions:
#   - id: legacy-migration
#     until: "2026-06-01"
#     paths: ["src/legacy/**"]
#     reason: "Legacy code migration in progress"
`;

  fs.writeFileSync(configPath, configContent);
  console.log(chalk.green(`✓ Created .diffesense.yml with profile: ${profile}`));
}

/**
 * Run CI GitHub command - generate GitHub Actions workflow
 */
function runCiGitHub(simple: boolean, outputPath: string): void {
  const template = simple ? getGitHubActionSimple() : getGitHubActionFull();

  if (outputPath === 'stdout') {
    console.log(template);
    return;
  }

  const dir = path.dirname(outputPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  fs.writeFileSync(outputPath, template);
  console.log(chalk.green(`✓ Created GitHub Actions workflow: ${outputPath}`));
  console.log(chalk.gray('  Commit and push to enable DiffeSense in your PRs'));
}

/**
 * Run CI GitLab command - generate GitLab CI config
 */
function runCiGitLab(simple: boolean, outputPath?: string): void {
  const template = simple ? getGitLabCISimple() : getGitLabCIFull();

  if (!outputPath || outputPath === 'stdout') {
    console.log(template);
    console.log(chalk.gray('\n# Add the above to your .gitlab-ci.yml'));
    return;
  }

  fs.writeFileSync(outputPath, template);
  console.log(chalk.green(`✓ Created GitLab CI config: ${outputPath}`));
}

/**
 * GitHub Actions workflow (full version)
 */
function getGitHubActionFull(): string {
  return `# DiffeSense GitHub Action
# Change-risk analysis for pull requests

name: DiffeSense Risk Analysis

on:
  pull_request:
    types: [opened, synchronize, reopened]
    branches: [main, master, develop]

permissions:
  contents: read
  pull-requests: write
  statuses: write

jobs:
  risk-analysis:
    name: Analyze Change Risk
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
          ref: \${{ github.event.pull_request.head.sha }}

      - uses: actions/setup-node@v4
        with:
          node-version: '18'
          cache: 'npm'

      - name: Install DiffeSense
        run: npm install -g diffesense

      - name: Run Analysis
        id: diffesense
        run: |
          # Use enterprise policy pack for strict CI gating
          dsense --base \${{ github.event.pull_request.base.ref }} --policy-pack enterprise --format json > report.json || true
          dsense --base \${{ github.event.pull_request.base.ref }} --policy-pack enterprise --format markdown --details > report.md || true

          EXIT_CODE=$(jq -r '.exitCode' report.json)
          RISK=$(jq -r '.summary.highestRisk' report.json)
          echo "exit_code=$EXIT_CODE" >> $GITHUB_OUTPUT
          echo "risk=$RISK" >> $GITHUB_OUTPUT

      - name: Post PR Comment
        uses: actions/github-script@v7
        with:
          script: |
            const fs = require('fs');
            const MARKER = '<!-- diffesense-comment -->';
            let report = fs.readFileSync('report.md', 'utf8');
            
            if (!report.includes(MARKER)) {
              report = MARKER + '\\n' + report;
            }
            const { data: comments } = await github.rest.issues.listComments({
              owner: context.repo.owner,
              repo: context.repo.repo,
              issue_number: context.issue.number,
            });
            
            const existing = comments.find(c => c.body.includes(MARKER));
            if (existing) {
              await github.rest.issues.updateComment({
                owner: context.repo.owner,
                repo: context.repo.repo,
                comment_id: existing.id,
                body: report
              });
              console.log('Updated existing DiffeSense comment');
            } else {
              await github.rest.issues.createComment({
                owner: context.repo.owner,
                repo: context.repo.repo,
                issue_number: context.issue.number,
                body: report
              });
              console.log('Created new DiffeSense comment');
            }

      - name: Set Status
        uses: actions/github-script@v7
        with:
          script: |
            const state = '\${{ steps.diffesense.outputs.exit_code }}' === '1' ? 'failure' : 'success';
            await github.rest.repos.createCommitStatus({
              owner: context.repo.owner,
              repo: context.repo.repo,
              sha: context.payload.pull_request.head.sha,
              state,
              description: 'Risk: \${{ steps.diffesense.outputs.risk }}/10',
              context: 'DiffeSense'
            });

      - uses: actions/upload-artifact@v4
        with:
          name: diffesense-reports
          path: report.*
`;
}

/**
 * GitHub Actions workflow (simple version)
 */
function getGitHubActionSimple(): string {
  return `# DiffeSense GitHub Action (Simple)
name: DiffeSense

on:
  pull_request:
    branches: [main, master]

permissions:
  contents: read
  pull-requests: write

jobs:
  analyze:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0

      - uses: actions/setup-node@v4
        with:
          node-version: '18'

      - run: npm install -g diffesense

      - name: Analyze
        run: dsense --base \${{ github.event.pull_request.base.ref }} --format markdown > report.md

      - name: Comment
        uses: actions/github-script@v7
        with:
          script: |
            const fs = require('fs');
            const report = fs.readFileSync('report.md', 'utf8');
            github.rest.issues.createComment({
              owner: context.repo.owner,
              repo: context.repo.repo,
              issue_number: context.issue.number,
              body: report
            });
`;
}

/**
 * GitLab CI config (full version)
 */
function getGitLabCIFull(): string {
  return `# DiffeSense GitLab CI
# Add to your .gitlab-ci.yml

diffesense:
  image: node:18-alpine
  stage: test
  rules:
    - if: $CI_PIPELINE_SOURCE == "merge_request_event"
  before_script:
    - npm install -g diffesense
  script:
    - git fetch origin $CI_MERGE_REQUEST_TARGET_BRANCH_NAME 2>/dev/null || true
    - dsense --base $CI_MERGE_REQUEST_TARGET_BRANCH_NAME --format json > report.json || true
    - dsense --base $CI_MERGE_REQUEST_TARGET_BRANCH_NAME --format markdown > report.md || true
    - cat report.md
    - |
      EXIT_CODE=$(jq -r '.exitCode' report.json)
      if [ "$EXIT_CODE" = "1" ]; then
        echo "High-risk changes detected"
      fi
  artifacts:
    paths:
      - report.json
      - report.md
    when: always
  allow_failure: true
`;
}

/**
 * GitLab CI config (simple version)
 */
function getGitLabCISimple(): string {
  return `# DiffeSense GitLab CI (Simple)
diffesense:
  image: node:18-alpine
  stage: test
  rules:
    - if: $CI_PIPELINE_SOURCE == "merge_request_event"
  before_script:
    - npm install -g diffesense
  script:
    - git fetch origin $CI_MERGE_REQUEST_TARGET_BRANCH_NAME 2>/dev/null || true
    - dsense --base $CI_MERGE_REQUEST_TARGET_BRANCH_NAME --format markdown
  allow_failure: true
`;
}

/**
 * CLI Analysis Options
 */
interface CLIAnalysisOptions {
  scope?: string;
  base?: string;
  commit?: string;
  range?: string;
  profile?: string;
  policyPack?: string;
  detector?: string;
  format?: string;
  config?: string;
  threshold?: number;
  top?: number;
  showAll?: boolean;
  blastRadius?: boolean;
  quiet?: boolean;
  all?: boolean;
  includeTests?: boolean;
  includeConfig?: boolean;
  context?: number;
  diffFocus?: boolean;
  classScoring?: boolean;
  determinismCheck?: boolean;
  explainIgnore?: boolean;
  details?: boolean;
  verbose?: boolean;
  cache?: boolean;
  clearCache?: boolean;
}

/**
 * CLI Analysis result (for backwards compatibility)
 */
export interface CliAnalysisResult {
  output: string;
  exitCode: 0 | 1 | 2;
  summary: {
    changedCount: number;
    analyzedCount: number;
    highestRisk: number;
    blockerCount: number;
    warningCount: number;
  };
}

/**
 * Main analysis function - thin wrapper around core analyze()
 */
async function performAnalysis(options: CLIAnalysisOptions): Promise<CliAnalysisResult> {
  const cwd = process.cwd();
  const format = options.format || 'console';
  const quiet = options.quiet || false;
  const determinismCheck = options.determinismCheck || false;
  const explainIgnoreFlag = options.explainIgnore || false;
  const useCache = options.cache !== false;

  const cache = createCache(cwd, { enabled: useCache });

  if (options.clearCache) {
    const cleared = cache.clear();
    if (!quiet) {
      logDiagnostic(chalk.dim(`Cleared ${cleared} cache entries`));
    }
  }

  const policyPackName = options.policyPack as PolicyPackName | undefined;

  // Resolve the user's config here so the pack can be merged with it.
  // Previously applyPolicyPack() was called with no config, so every
  // `failOn` setting in .diffesense.yml — minHighestRisk, severityCounts,
  // categoricalBlockers — was silently ignored while still being documented
  // by `dsense init` and accepted by the schema.
  const { config: userConfig } = resolveConfig({ configPath: options.config, cwd });
  const { pack: activePack, effectiveConfig } = applyPolicyPack(policyPackName, userConfig);

  if (!quiet && policyPackName && isValidPolicyPack(policyPackName)) {
    logDiagnostic(chalk.dim(`Using policy pack: ${activePack.name}`));
  }

  let resolvedScope: DiffScope;
  let scopeAutoDetected = false;

  if (options.commit) {
    resolvedScope = 'commit';
  } else if (options.range) {
    resolvedScope = 'range';
  } else if (options.scope) {
    // An unrecognised scope used to fall through to an empty diff and exit 0.
    // A typo like `--scope stagd` produced a silent PASS in CI.
    const normalized = options.scope === 'worktree' ? 'working' : options.scope;
    const validScopes: DiffScope[] = ['branch', 'staged', 'working', 'commit', 'range'];
    if (!validScopes.includes(normalized as DiffScope)) {
      throw new Error(
        `Invalid scope: '${options.scope}'. Expected one of: ${validScopes.join(', ')}`,
      );
    }
    resolvedScope = normalized as DiffScope;
  } else {
    const detected = autoDetectScope(cwd);
    resolvedScope = detected.scope;
    scopeAutoDetected = true;
    if (!quiet) {
      logDiagnostic(chalk.dim(`Auto-detected scope: ${resolvedScope} (${detected.reason})`));
    }
  }

  if (explainIgnoreFlag) {
    const { getChangedFiles } = require('../git/diff');
    const { explainIgnoreMultiple, formatIgnoreExplanations } = require('../core/ignore');

    const changedFiles = getChangedFiles({
      scope: resolvedScope,
      base: options.base || 'main',
      commit: options.commit,
      range: options.range,
      cwd,
      ignoreConfig: { includeTests: true, includeConfig: true },
    });

    const ignoreConfig = {
      includeTests: options.includeTests || false,
      includeConfig: options.includeConfig || false,
    };

    const allPaths = changedFiles.map((f: { path: string }) => f.path);
    const explanations = explainIgnoreMultiple(allPaths, ignoreConfig);

    return {
      output: formatIgnoreExplanations(explanations),
      exitCode: 0,
      summary: {
        changedCount: allPaths.length,
        analyzedCount: 0,
        highestRisk: 0,
        blockerCount: 0,
        warningCount: 0,
      },
    };
  }

  const effectiveThreshold = options.threshold ?? effectiveConfig.failThreshold;

  const suppressionsHash = getSuppressionsHash(cwd);

  // The config *file* has to be part of the cache key. Without it, editing
  // .diffesense.yml to tighten policy and re-running returns the stale PASS
  // that was cached under the old policy.
  let configFileContent = '';
  try {
    const configFilePath = options.config
      ? path.isAbsolute(options.config)
        ? options.config
        : path.join(cwd, options.config)
      : findConfigFile(cwd);
    if (configFilePath && fs.existsSync(configFilePath)) {
      configFileContent = fs.readFileSync(configFilePath, 'utf-8');
    }
  } catch {
    // Unreadable config is reported by resolveConfig; for cache-key purposes
    // an empty string just means "no config contribution".
  }

  const cacheKeyComponents = buildCacheKeyComponents({
    cwd,
    scope: resolvedScope,
    base: options.base || 'main',
    toolVersion: VERSION,
    config: {
      profile: options.profile,
      detector: options.detector,
      threshold: effectiveThreshold,
      policyPack: policyPackName,
      includeTests: options.includeTests,
      includeConfig: options.includeConfig,
      skipBlastRadius: options.blastRadius === false,
      analyzeAll: options.all,
      // Resolved fail policy — a pack default change must invalidate the cache.
      categoricalBlockers: [...effectiveConfig.categoricalBlockers],
      severityCounts: effectiveConfig.severityCounts,
      configFile: configFileContent,
    },
    suppressionsHash,
  });

  const startTime = Date.now();
  const cached = cache.get<import('../core/analyze').AnalysisResult>(cacheKeyComponents);

  let result: import('../core/analyze').AnalysisResult;

  if (cached) {
    result = cached.data;
    if (!quiet) {
      const savedTime = cached.computeTimeMs - (Date.now() - startTime);
      logDiagnostic(chalk.dim(`Using cached result (saved ~${Math.max(0, savedTime)}ms)`));
    }
  } else {
    result = await analyze({
      cwd,
      scope: resolvedScope,
      base: options.base,
      commit: options.commit,
      range: options.range,
      profile: options.profile,
      detector: options.detector as DetectorProfile,
      configPath: options.config,
      threshold: effectiveThreshold,
      includeTests: options.includeTests,
      includeConfig: options.includeConfig,
      contextLines: options.context,
      skipBlastRadius: options.blastRadius === false,
      fullFileAnalysis: options.diffFocus === false,
      classBasedScoring: options.classScoring,
      analyzeAll: options.all,
      categoricalBlockers: effectiveConfig.categoricalBlockers,
      severityCounts: effectiveConfig.severityCounts,
    });

    if (result.success && useCache) {
      const computeTimeMs = Date.now() - startTime;
      cache.set(cacheKeyComponents, result, computeTimeMs);
    }
  }

  const outputConfig = {
    showAll: options.showAll || false,
    topN: options.top ?? effectiveConfig.topN,
    details: options.details ?? effectiveConfig.details,
    quiet,
    verbose: options.verbose || false,
    policyPack: activePack.name,
  };

  /**
   * Format the payload for the selected output format.
   *
   * Machine-readable formats always return their full payload, even when there
   * is nothing to report and even under --quiet, so that downstream parsers
   * (jq, PR bots, dashboards) never receive an empty or human-readable body.
   */
  const formatResult = (r: import('../core/analyze').AnalysisResult): string => {
    switch (format) {
      case 'markdown':
        return formatMarkdownOutput(r, outputConfig);
      case 'json':
        return formatJsonOutput(r, outputConfig);
      default:
        return formatConsoleOutput(r, outputConfig);
    }
  };

  if (!result.success) {
    if (isMachineReadableFormat(format)) {
      return {
        output: formatResult(result),
        exitCode: 2,
        summary: {
          changedCount: 0,
          analyzedCount: 0,
          highestRisk: 0,
          blockerCount: 0,
          warningCount: 0,
        },
      };
    }
    return {
      output: chalk.red(result.error || 'Analysis failed'),
      exitCode: 2,
      summary: {
        changedCount: 0,
        analyzedCount: 0,
        highestRisk: 0,
        blockerCount: 0,
        warningCount: 0,
      },
    };
  }

  if (result.summary.analyzedCount === 0 && isMachineReadableFormat(format)) {
    return {
      output: formatResult(result),
      exitCode: result.exitCode,
      summary: {
        changedCount: result.summary.changedCount,
        analyzedCount: 0,
        highestRisk: 0,
        blockerCount: 0,
        warningCount: 0,
      },
    };
  }

  if (result.summary.analyzedCount === 0) {
    let msg: string;
    if (result.summary.changedCount === 0) {
      if (resolvedScope === 'branch' && !scopeAutoDetected) {
        const hasLocal = hasWorkingChanges(cwd) || hasStagedChanges(cwd);
        if (hasLocal) {
          msg = `No committed changes found.

${chalk.yellow('Tip:')} You have uncommitted changes in your working tree.
Try:
  ${chalk.cyan('diffesense')}                  ${chalk.dim('# auto-detect local changes')}
  ${chalk.cyan('diffesense --scope working')}  ${chalk.dim('# analyze uncommitted changes')}
  ${chalk.cyan('diffesense --scope staged')}   ${chalk.dim('# analyze staged changes')}`;
        } else {
          msg = 'No source files changed';
        }
      } else {
        msg = 'No source files changed';
      }
    } else {
      const relativePath = getRelativePathFromGitRoot(cwd);
      if (relativePath) {
        const gitRoot = getGitRoot(cwd);
        msg = `No analyzable files found

${chalk.yellow('Note:')} You are running from a subdirectory: ${chalk.cyan(relativePath)}
Git diff paths are relative to repo root: ${chalk.dim(gitRoot || '')}

${chalk.yellow('Tip:')} Run DiffeSense from the git root directory:
  ${chalk.cyan(`cd ${gitRoot}`)}
  ${chalk.cyan('dsense')}`;
      } else {
        msg = 'No analyzable files found';
      }
    }
    return {
      output: quiet ? '' : msg,
      exitCode: 0,
      summary: {
        changedCount: result.summary.changedCount,
        analyzedCount: 0,
        highestRisk: 0,
        blockerCount: 0,
        warningCount: 0,
      },
    };
  }

  // --quiet suppresses the clean-run report for humans only. Machine-readable
  // formats keep emitting their payload so CI consumers always get valid data.
  if (
    quiet &&
    !isMachineReadableFormat(format) &&
    result.summary.blockerCount === 0 &&
    result.summary.warningCount === 0
  ) {
    return {
      output: '',
      exitCode: 0,
      summary: {
        changedCount: result.summary.changedCount,
        analyzedCount: result.summary.analyzedCount,
        highestRisk: result.summary.highestRisk,
        blockerCount: 0,
        warningCount: 0,
      },
    };
  }

  let output: string = formatResult(result);

  if (determinismCheck) {
    const {
      checkDeterminism,
      formatDeterminismResult,
      formatDeterminismJson,
    } = require('../core/determinism');

    const { execSync } = require('child_process');
    let diffContent = '';
    try {
      if (result.meta.scope === 'staged') {
        diffContent = execSync('git diff --cached', { cwd, encoding: 'utf-8' });
      } else if (result.meta.scope === 'worktree') {
        diffContent = execSync('git diff', { cwd, encoding: 'utf-8' });
      } else {
        diffContent = execSync(`git diff ${result.meta.base}...HEAD`, { cwd, encoding: 'utf-8' });
      }
    } catch {
      diffContent = '';
    }

    const jsonOutput = formatJsonOutput(result, outputConfig);
    const signalsDetected = result.files.reduce((sum, f) => sum + f.evidence.length, 0);

    const deterministmResult = checkDeterminism(
      {
        diffContent,
        configJson: JSON.stringify(result.config),
        profile: result.meta.profile,
        options: {
          scope: result.meta.scope,
          base: result.meta.base,
          topN: outputConfig.topN,
          includeTests: options.includeTests || false,
          includeConfig: options.includeConfig || false,
        },
      },
      {
        resultJson: jsonOutput,
        filesAnalyzed: result.summary.analyzedCount,
        signalsDetected,
      },
    );

    if (format === 'json') {
      // Merge into the existing payload — appending would emit two
      // concatenated JSON objects, which is not parseable.
      const merged = {
        ...JSON.parse(output),
        ...JSON.parse(formatDeterminismJson(deterministmResult)),
      };
      output = JSON.stringify(merged, null, 2);
    } else {
      output += '\n';
      output += formatDeterminismResult(deterministmResult);
    }
  }

  return {
    output,
    exitCode: result.exitCode,
    summary: {
      changedCount: result.summary.changedCount,
      analyzedCount: result.summary.analyzedCount,
      highestRisk: result.summary.highestRisk,
      blockerCount: result.summary.blockerCount,
      warningCount: result.summary.warningCount,
    },
  };
}

/**
 * Main CLI entry point - calls performAnalysis and handles exit
 */
async function runAnalysis(options: CLIAnalysisOptions): Promise<void> {
  try {
    const result = await performAnalysis(options);
    writeOutputAndSetExitCode(result.output, result.exitCode);
  } catch (error) {
    console.error(chalk.red('Error:'), error instanceof Error ? error.message : error);
    process.exitCode = 2;
  }
}

export { performAnalysis };
