import { AnalysisResult } from '../../core/analyze';
import { sortFilesBySeverity } from '../../core/severity';
import { VERSION, SCHEMA_VERSION } from '../../version';
import { getSignalDescription, parseRiskReason } from '../signalDescriptions';
import { CRITICAL_SIGNAL_RULE_ID } from '../../policy/criticalSignals';

export interface JsonOutput {
  schemaVersion: string;
  toolVersion: string;
  success: boolean;
  exitCode: 0 | 1 | 2;
  status: 'PASS' | 'FAIL' | 'ERROR';
  /** Why the run failed. Empty on PASS. */
  failReasons: string[];
  meta: {
    cwd: string;
    repo: string;
    scope: string;
    base: string;
    range: string;
    profile: string;
    detector: string;
    config: {
      source: string;
      path?: string;
    };
    branch: string | null;
    timestamp: string;
  };
  summary: {
    changedCount: number;
    analyzedCount: number;
    ignoredCount: number;
    warningCount: number;
    highestRisk: number;
    blockerCount: number;
    topN: number;
  };
  files: JsonIssue[];
  ignoredFiles: Array<{ path: string; reason: string }>;
  warnings: Array<{
    code: string;
    message: string;
    path?: string;
    phase?: string;
    severity?: 'info' | 'warning' | 'error';
    recoverable?: boolean;
    cause?: string;
  }>;
  health: {
    status: 'healthy' | 'degraded' | 'partial';
    filesAttempted: number;
    filesAnalyzed: number;
    filesSkipped: number;
    filesFailed: number;
    warningsCount: number;
    importResolutionRate?: number;
  };
  evaluation: {
    outcome: 'PASS' | 'FAIL';
    blockers: Array<{ ruleId: string; message: string; file: string }>;
    warnings: Array<{ ruleId: string; message: string; file: string }>;
  } | null;
}

export interface JsonSignal {
  id: string;
  category: 'security' | 'behavioral' | 'style';
  title: string;
  summary: string;
  impact: string;
  recommendation: string;
}

export interface JsonIssue {
  path: string;
  riskScore: number;
  gatedRiskScore: number;
  severity: 'LOW' | 'MED' | 'HIGH' | 'CRITICAL';
  blastRadius: number;
  signalTypes: string[];
  /** Subset of signalTypes that cleared the confidence gate as high-impact. */
  blockingSignalTypes: string[];
  reasons: string[];
  signals: JsonSignal[];
  evidence: Array<{
    signal?: string;
    line?: number;
    message: string;
    severity: 'error' | 'warning' | 'info';
  }>;
  gateStats?: {
    blocking: number;
    advisory: number;
    filtered: number;
    total: number;
  };
}

/**
 * Format analysis result as JSON for CI/CD parsers
 */
export function formatJsonOutput(
  result: AnalysisResult,
  config: { topN?: number; showAll?: boolean } = {},
): string {
  const topN = config.topN || 5;

  // JSON is a machine contract: it always carries every analyzed file, sorted
  // by severity. topN is a human noise budget and would silently hide files
  // from CI consumers, dashboards and jq queries — `summary.topN` reports what
  // the console view would have shown so callers can reproduce it themselves.
  const files = sortFilesBySeverity(result.files);
  const visibleCount = config.showAll ? files.length : Math.min(topN, files.length);

  const repoName = result.meta.cwd.split(/[/\\]/).pop() || 'unknown';
  const range = result.meta.isDiffAnalysis ? `${result.meta.base}...HEAD` : 'full';

  const status: 'PASS' | 'FAIL' | 'ERROR' =
    result.exitCode === 0 ? 'PASS' : result.exitCode === 1 ? 'FAIL' : 'ERROR';

  const output: JsonOutput = {
    schemaVersion: SCHEMA_VERSION,
    toolVersion: VERSION,
    success: result.success,
    exitCode: result.exitCode,
    status,
    failReasons: result.failReasons ?? [],
    meta: {
      cwd: result.meta.cwd,
      repo: repoName,
      scope: result.meta.scope,
      base: result.meta.base,
      range,
      profile: result.meta.profile,
      detector: result.meta.detector,
      config: {
        source: result.meta.configSource,
      },
      branch: result.meta.branch,
      timestamp: result.meta.timestamp,
    },
    summary: {
      changedCount: result.summary.changedCount,
      analyzedCount: result.summary.analyzedCount,
      ignoredCount: result.summary.ignoredCount,
      warningCount: result.summary.warningCount,
      highestRisk: parseFloat(result.summary.highestRisk.toFixed(1)),
      blockerCount: result.summary.blockerCount,
      topN: visibleCount,
    },
    files: files.map((file) => {
      // Extract signal IDs from reasons and enrich with descriptions
      const signalIds = extractSignalIds(file.riskReasons);
      const enrichedSignals: JsonSignal[] = signalIds.map((id) => {
        const desc = getSignalDescription(id);
        return {
          id,
          category: desc.category,
          title: desc.title,
          summary: desc.summary,
          impact: desc.impact,
          recommendation: desc.recommendation,
        };
      });

      return {
        path: file.path,
        riskScore: parseFloat(file.riskScore.toFixed(1)),
        gatedRiskScore: parseFloat(file.gatedRiskScore.toFixed(1)),
        severity: file.severity,
        blastRadius: file.blastRadius,
        signalTypes: file.signalTypes,
        blockingSignalTypes: file.blockingSignalTypes ?? [],
        reasons: file.riskReasons,
        signals: enrichedSignals,
        evidence: file.evidence.map((ev) => ({
          signal: ev.tag,
          line: ev.line,
          message: ev.message,
          severity: ev.severity,
        })),
        gateStats: file.gateStats,
      };
    }),
    ignoredFiles: result.ignoredFiles,
    warnings: result.warnings,
    health: {
      status: result.health.status,
      filesAttempted: result.health.filesAttempted,
      filesAnalyzed: result.health.filesAnalyzed,
      filesSkipped: result.health.filesSkipped,
      filesFailed: result.health.filesFailed,
      warningsCount: result.health.warningsCount,
      importResolutionRate:
        result.health.importResolutionRate !== undefined
          ? parseFloat(result.health.importResolutionRate.toFixed(3))
          : undefined,
    },
    evaluation: result.evaluation
      ? {
          outcome: result.exitCode === 0 ? 'PASS' : 'FAIL',
          blockers: result.evaluation.blockers.map((b) => ({
            ruleId: b.ruleId,
            message: describeRule(b.ruleId),
            file: b.file.path,
          })),
          warnings: result.evaluation.warnings.map((w) => ({
            ruleId: w.ruleId,
            message: describeRule(w.ruleId),
            file: w.file.path,
          })),
        }
      : null,
  };

  return JSON.stringify(output, null, 2);
}

/**
 * Human-readable description of why a rule matched.
 *
 * Previously hardcoded to "File riskScore >= threshold", which became wrong
 * once rules other than the threshold rule could produce blockers.
 */
function describeRule(ruleId: string): string {
  if (ruleId === CRITICAL_SIGNAL_RULE_ID) {
    return 'High-confidence critical security signal — blocks regardless of risk score';
  }
  return `Matched policy rule: ${ruleId}`;
}

/**
 * Extract signal IDs from risk reasons
 * Input format: "Category: signal1, signal2 (+score)"
 */
function extractSignalIds(reasons: string[]): string[] {
  const ids: string[] = [];

  for (const reason of reasons) {
    const parsed = parseRiskReason(reason);
    if (parsed) {
      for (const signal of parsed.signals) {
        if (!ids.includes(signal.id)) {
          ids.push(signal.id);
        }
      }
    }
  }

  return ids;
}
