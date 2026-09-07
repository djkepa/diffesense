import chalk from 'chalk';
import * as path from 'path';
import { AnalysisResult } from '../../core/analyze';
import { sortFilesBySeverity } from '../../core/severity';
import { getActiveSuppressions } from '../../core/suppressions';
import { VERSION } from '../../version';
import { formatReasonDefault, formatReasonDetailed } from '../signalDescriptions';

/**
 * Render a file path for the terminal.
 *
 * Paths stay relative to the repo root: that is what the docs show, what the
 * JSON and Markdown formatters emit, and what a reviewer can paste. Absolute
 * paths also leaked the developer's directory layout into CI logs.
 */
function displayPath(filePath: string, cwd: string): string {
  const rel = path.isAbsolute(filePath) ? path.relative(cwd, filePath) : filePath;
  return rel.replace(/\\/g, '/');
}

export interface OutputContext {
  scope: string;
  base: string;
  branch: string | null;
  profile: string;
  changedCount: number;
  analyzedCount: number;
  isDiffAnalysis?: boolean;
}

export interface ConsoleOutputConfig {
  showAll?: boolean;
  topN?: number;
  details?: boolean;
  quiet?: boolean;
  verbose?: boolean;
}

export function formatConsoleOutput(
  result: AnalysisResult,
  config: ConsoleOutputConfig = {},
): string {
  if (config.quiet) {
    return formatQuietOutput(result);
  }

  let body: string;
  if (config.details) {
    body = formatDetailedOutput(result, config);
  } else {
    body = formatDefaultOutput(result, config);
  }

  if (config.verbose) {
    const diag = formatVerboseDiagnostics(result);
    if (diag) {
      body = body + '\n' + diag;
    }
  } else {
    // Non-verbose: show a one-line hint only if health is not healthy.
    if (result.health && result.health.status !== 'healthy') {
      body =
        body +
        '\n' +
        chalk.yellow(
          `Analysis health: ${result.health.status} (${result.health.warningsCount} warning(s)). ` +
            `Run with ${chalk.cyan('--verbose')} for details.`,
        ) +
        '\n';
    }
  }

  return body;
}

/**
 * Render structured warnings + health stats grouped by phase.
 * Only shown when --verbose is passed.
 */
function formatVerboseDiagnostics(result: AnalysisResult): string {
  const lines: string[] = [];
  const health = result.health;

  lines.push('');
  lines.push(chalk.bold.white('Analysis Diagnostics'));
  lines.push(chalk.gray('─'.repeat(30)));

  const statusColor =
    health.status === 'healthy'
      ? chalk.green
      : health.status === 'degraded'
        ? chalk.yellow
        : chalk.red;
  lines.push(`  Health:              ${statusColor.bold(health.status)}`);
  lines.push(`  Files attempted:     ${health.filesAttempted}`);
  lines.push(`  Files analyzed:      ${health.filesAnalyzed}`);
  lines.push(`  Files skipped:       ${health.filesSkipped}` + chalk.dim(' (e.g. deleted)'));
  lines.push(
    `  Files failed:        ${health.filesFailed > 0 ? chalk.red(health.filesFailed) : '0'}`,
  );
  if (health.importResolutionRate !== undefined) {
    const pct = (health.importResolutionRate * 100).toFixed(0);
    lines.push(`  Import resolution:   ${pct}%` + chalk.dim(' of relative imports resolved'));
  }
  lines.push(`  Warnings:            ${health.warningsCount}`);
  lines.push('');

  if (result.warnings.length === 0) {
    return lines.join('\n');
  }

  // Group warnings by phase.
  const byPhase = new Map<string, typeof result.warnings>();
  for (const w of result.warnings) {
    const phase = w.phase || 'unknown';
    const list = byPhase.get(phase) || [];
    list.push(w);
    byPhase.set(phase, list);
  }

  lines.push(chalk.bold.white('Warnings by phase'));
  lines.push(chalk.gray('─'.repeat(30)));
  for (const [phase, warns] of byPhase) {
    lines.push(chalk.cyan(`  [${phase}]`) + chalk.dim(` (${warns.length})`));
    for (const w of warns) {
      const sev = w.severity || 'warning';
      const icon =
        sev === 'error' ? chalk.red('✖') : sev === 'warning' ? chalk.yellow('⚠') : chalk.blue('ℹ');
      const code = chalk.dim(`[${w.code}]`);
      const pathStr = w.path ? chalk.cyan(` ${w.path}`) : '';
      lines.push(`    ${icon} ${code}${pathStr} ${w.message}`);
      if (w.cause) {
        lines.push(chalk.dim(`        cause: ${w.cause}`));
      }
    }
  }
  lines.push('');

  return lines.join('\n');
}

function formatQuietOutput(result: AnalysisResult): string {
  const status = result.exitCode === 0 ? 'PASS' : result.exitCode === 1 ? 'FAIL' : 'ERROR';
  return `DiffeSense ${VERSION} | ${status} | risk=${result.summary.highestRisk.toFixed(
    1,
  )} | files=${result.summary.analyzedCount} | blockers=${result.summary.blockerCount}`;
}

function formatDefaultOutput(result: AnalysisResult, config: ConsoleOutputConfig): string {
  const lines: string[] = [];
  const cwd = result.meta.cwd;

  lines.push('');
  lines.push(chalk.bold.cyan(`DiffeSense ${VERSION}`));
  lines.push('');

  if (result.exitCode === 0) {
    lines.push(chalk.bgGreen.black.bold(' PASS ') + chalk.green(' No blocking issues found'));
  } else if (result.exitCode === 1) {
    lines.push(
      chalk.bgRed.white.bold(' FAIL ') +
        chalk.red(` ${result.summary.blockerCount} blocking issue(s) detected`),
    );
    // Always say why. A FAIL the reader cannot explain is a FAIL they disable.
    for (const reason of result.failReasons) {
      lines.push(chalk.red(`  ✖ ${formatFailReason(reason, cwd)}`));
    }
  } else {
    lines.push(chalk.bgYellow.black.bold(' ERROR ') + chalk.yellow(' Analysis encountered errors'));
  }
  lines.push('');

  if (result.files.length > 0) {
    const topN = config.topN || 5;
    const sorted = sortFilesBySeverity(result.files);
    const topFiles = config.showAll ? sorted : sorted.slice(0, topN);

    if (!config.showAll && sorted.length > 0) {
      lines.push(chalk.bold.white(`TOP ${Math.min(topN, sorted.length)} RISKS`));
      lines.push('');
    }

    for (const file of topFiles) {
      const sevBadge = formatSeverityBadge(file.severity);
      const riskScore = formatRiskScore(file.riskScore);

      // Show the gated score whenever it differs from the displayed one.
      // Otherwise the output reads "HIGH 7.6/10" next to "PASS", and the user
      // has no way to know that only 5.6 of those points can affect the gate.
      const gatedNote =
        Math.abs(file.riskScore - file.gatedRiskScore) >= 0.05
          ? chalk.dim(` (gated ${file.gatedRiskScore.toFixed(1)} for PASS/FAIL)`)
          : '';

      lines.push(`${sevBadge} ${riskScore}${gatedNote}`);

      lines.push(chalk.cyan(displayPath(file.path, cwd)));

      if (file.riskReasons.length > 0) {
        for (const reason of file.riskReasons) {
          const { icon, color } = getReasonStyle(reason);
          const humanReadable = formatReasonDefault(reason);
          lines.push(color(`  ${icon} ${humanReadable}`));
        }
      }

      if (file.blastRadius > 0) {
        lines.push(chalk.yellow(`  ⚡ Blast radius: ${file.blastRadius} dependent(s)`));
      }

      lines.push('');
    }

    if (!config.showAll && sorted.length > topN) {
      const hiddenCount = sorted.length - topN;
      lines.push(chalk.dim(`  ... ${hiddenCount} more file(s) not shown`));
      lines.push(
        chalk.dim(
          `  Run with ${chalk.cyan('--details')} for full breakdown or ${chalk.cyan(
            '--show-all',
          )} to see all files`,
        ),
      );
      lines.push('');
    }
  }

  lines.push(formatSummaryBox(result));
  lines.push('');

  if (result.summary.blockerCount > 0 || result.summary.highestRisk >= 7.0) {
    lines.push(chalk.yellow.bold('→ What to do:'));
    lines.push(chalk.white('  1. Review the high-risk files listed above'));
    lines.push(
      chalk.white('  2. Run ') +
        chalk.cyan('dsense --details') +
        chalk.white(' for full breakdown'),
    );
    lines.push(
      chalk.white('  3. Run ') + chalk.cyan('npm test') + chalk.white(' before committing'),
    );
    lines.push('');
  }

  if (result.ignoredFiles.length > 0) {
    lines.push(
      chalk.dim(
        `${result.ignoredFiles.length} file(s) ignored — run with ${chalk.cyan(
          '--explain-ignore',
        )} to see why`,
      ),
    );
    lines.push('');
  }

  return lines.join('\n');
}

function formatDetailedOutput(result: AnalysisResult, _config: ConsoleOutputConfig): string {
  const lines: string[] = [];
  const cwd = result.meta.cwd;

  lines.push('');
  lines.push(chalk.bold.cyan(`DiffeSense ${VERSION}`) + chalk.gray(' — Detailed Analysis'));
  lines.push(chalk.gray('═'.repeat(60)));
  lines.push('');

  const sorted = sortFilesBySeverity(result.files);

  const gateStats = calculateGateStats(result);
  if (gateStats.total > 0) {
    lines.push(chalk.bold.white('Signal Summary'));
    lines.push(chalk.gray('─'.repeat(30)));
    lines.push(`  ${chalk.red.bold(gateStats.blocking)} high-impact signals (can block)`);
    lines.push(`  ${chalk.yellow(gateStats.advisory)} advisory signals`);
    lines.push(`  ${chalk.dim(gateStats.filtered)} filtered (low confidence)`);
    lines.push('');
  }

  for (const file of sorted) {
    const sevBadge = formatSeverityBadge(file.severity);
    lines.push(`${sevBadge} ${chalk.bold.white(displayPath(file.path, cwd))}`);
    lines.push('');

    lines.push(chalk.gray('  ┌─ Risk Score:       ') + formatRiskScore(file.riskScore));
    lines.push(
      chalk.gray('  ├─ Gated Score:      ') +
        formatRiskScore(file.gatedRiskScore) +
        chalk.dim(' (for PASS/FAIL)'),
    );
    lines.push(
      chalk.gray('  └─ Blast Radius:     ') +
        (file.blastRadius > 0
          ? chalk.yellow(`${file.blastRadius} dependents`)
          : chalk.dim('isolated')),
    );
    lines.push('');

    if (file.gateStats && (file.gateStats.advisory > 0 || file.gateStats.filtered > 0)) {
      lines.push(
        chalk.dim(
          `  Signals: ${file.gateStats.blocking} high-impact, ${file.gateStats.advisory} advisory, ${file.gateStats.filtered} filtered`,
        ),
      );
      lines.push('');
    }

    if (file.evidence.length > 0) {
      lines.push(chalk.bold.white('  Signals Detected:'));
      for (const ev of file.evidence) {
        const sevIcon =
          ev.severity === 'error'
            ? chalk.red('✖')
            : ev.severity === 'warning'
              ? chalk.yellow('⚠')
              : chalk.blue('ℹ');
        const lineNum = ev.line ? chalk.gray(` :${ev.line}`) : '';
        lines.push(`    ${sevIcon} ${ev.message}${lineNum}`);
      }
      lines.push('');
    }

    if (file.riskReasons.length > 0) {
      lines.push(chalk.bold.white('  Risk Breakdown:'));
      for (const reason of file.riskReasons) {
        const { color } = getReasonStyle(reason);

        const detailed = formatReasonDetailed(reason);
        for (const line of detailed) {
          lines.push(color(`    → ${line}`));
        }
      }
      lines.push('');
    }

    lines.push(chalk.gray('─'.repeat(60)));
    lines.push('');
  }

  if (result.evaluation) {
    lines.push(chalk.bold.white('Policy Evaluation'));
    lines.push(chalk.gray('─'.repeat(30)));
    const outcomeColor = result.exitCode === 0 ? chalk.green : chalk.red;
    lines.push(`  Outcome:   ${outcomeColor.bold(result.exitCode === 0 ? 'PASS' : 'FAIL')}`);
    lines.push(
      `  Blockers:  ${
        result.evaluation.blockers.length > 0
          ? chalk.red.bold(result.evaluation.blockers.length)
          : chalk.green('0')
      }`,
    );
    lines.push(`  Warnings:  ${chalk.yellow(result.evaluation.warnings.length)}`);
    if (result.failReasons.length > 0) {
      lines.push('');
      lines.push(chalk.red('  Why it failed:'));
      for (const reason of result.failReasons) {
        lines.push(chalk.red(`    ✖ ${formatFailReason(reason, cwd)}`));
      }
    }
    lines.push('');
  }

  return lines.join('\n');
}

/**
 * Fail reasons carry file paths from the analysis layer, which may be
 * absolute. Normalise them the same way as everything else on screen.
 */
function formatFailReason(reason: string, cwd: string): string {
  const separator = reason.indexOf(': ');
  if (separator === -1) return reason;
  const maybePath = reason.slice(0, separator);
  if (!maybePath.includes('/') && !maybePath.includes('\\')) return reason;
  return `${displayPath(maybePath, cwd)}${reason.slice(separator)}`;
}

function formatSeverityBadge(severity: string): string {
  switch (severity) {
    case 'CRITICAL':
      return chalk.bgRed.white.bold(' CRITICAL ');
    case 'HIGH':
      return chalk.bgYellow.black.bold(' HIGH ');
    case 'MED':
      return chalk.bgCyan.black.bold(' MED ');
    case 'LOW':
      return chalk.bgGray.white(' LOW ');
    default:
      return chalk.bgGray.white(` ${severity} `);
  }
}

function formatRiskScore(score: number): string {
  const scoreStr = score.toFixed(1);
  if (score >= 8.0) return chalk.red.bold(`${scoreStr}/10`);
  if (score >= 6.0) return chalk.yellow.bold(`${scoreStr}/10`);
  if (score >= 4.0) return chalk.cyan(`${scoreStr}/10`);
  return chalk.green(`${scoreStr}/10`);
}

function formatSummaryBox(result: AnalysisResult): string {
  const lines: string[] = [];
  const sep = chalk.gray('  •  ');

  const filesStr =
    chalk.white('Files: ') +
    chalk.bold(`${result.summary.analyzedCount}/${result.summary.changedCount}`);
  const riskStr = chalk.white('Risk: ') + formatRiskScore(result.summary.highestRisk);
  const blockersStr =
    chalk.white('Blockers: ') +
    (result.summary.blockerCount > 0
      ? chalk.red.bold(result.summary.blockerCount)
      : chalk.green('0'));

  const gateStats = calculateGateStats(result);

  let suppressedCount = 0;
  try {
    const activeSuppressions = getActiveSuppressions(result.meta.cwd);
    suppressedCount = activeSuppressions.length;
  } catch {
    // Ignore errors when reading suppressions
  }

  lines.push(chalk.gray('─'.repeat(60)));
  lines.push(`${filesStr}${sep}${riskStr}${sep}${blockersStr}`);

  if (gateStats.filtered > 0 || gateStats.advisory > 0) {
    const gateStr =
      chalk.dim('Signals: ') +
      chalk.bold(gateStats.blocking.toString()) +
      chalk.dim(' high-impact, ') +
      chalk.dim(gateStats.advisory.toString()) +
      chalk.dim(' advisory, ') +
      chalk.dim(gateStats.filtered.toString()) +
      chalk.dim(' filtered');
    lines.push(gateStr);
  }

  if (suppressedCount > 0) {
    lines.push(
      chalk.dim(`Suppressed: ${suppressedCount} rule(s) active — run `) +
        chalk.cyan('dsense suppress list') +
        chalk.dim(' to see'),
    );
  }

  lines.push(chalk.gray('─'.repeat(60)));

  return lines.join('\n');
}

/**
 * Calculate aggregate gate stats from all files
 */
function calculateGateStats(result: AnalysisResult): {
  blocking: number;
  advisory: number;
  filtered: number;
  total: number;
} {
  let blocking = 0;
  let advisory = 0;
  let filtered = 0;

  for (const file of result.files) {
    if (file.gateStats) {
      blocking += file.gateStats.blocking;
      advisory += file.gateStats.advisory;
      filtered += file.gateStats.filtered;
    }
  }

  return { blocking, advisory, filtered, total: blocking + advisory + filtered };
}

function getReasonStyle(reason: string): { icon: string; color: (s: string) => string } {
  const lower = reason.toLowerCase();

  if (
    lower.includes('critical') ||
    lower.includes('security') ||
    lower.includes('auth') ||
    lower.includes('process-child') ||
    lower.includes('process-env')
  ) {
    return { icon: '→', color: chalk.red };
  }

  if (
    lower.includes('behavioral') ||
    lower.includes('async') ||
    lower.includes('network') ||
    lower.includes('fs-') ||
    lower.includes('node-sync') ||
    lower.includes('event-handler')
  ) {
    return { icon: '→', color: chalk.yellow };
  }

  if (
    lower.includes('style') ||
    lower.includes('maint') ||
    lower.includes('logging') ||
    lower.includes('long-') ||
    lower.includes('deep-')
  ) {
    return { icon: '→', color: chalk.cyan };
  }

  return { icon: '→', color: chalk.gray };
}
