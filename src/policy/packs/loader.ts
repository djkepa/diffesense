/**
 * Policy Pack Loader
 *
 * Applies policy pack settings to analysis configuration
 */

import { DiffeSenseConfig } from '../../config/schema';
import {
  PolicyPack,
  PolicyPackName,
  getPolicyPack,
  isValidPolicyPack,
  DEFAULT_POLICY_PACK,
  SeverityCounts,
  CategoryWeights,
} from './index';

export interface AppliedPolicyPack {
  pack: PolicyPack;
  effectiveConfig: EffectiveConfig;
}

export interface EffectiveConfig {
  failThreshold: number;
  minBlockers: number;
  severityCounts: SeverityCounts;
  /** Signal IDs that block on their own — see policy/criticalSignals.ts. */
  categoricalBlockers: readonly string[];
  topN: number;
  details: boolean;
  weights: CategoryWeights;
}

/**
 * Apply policy pack to configuration
 * Returns the effective settings after merging pack defaults with user config
 */
export function applyPolicyPack(
  packName: PolicyPackName | undefined,
  config?: Partial<DiffeSenseConfig>,
): AppliedPolicyPack {
  // Precedence: CLI flag > config file > built-in default.
  // The config file's `policyPack` used to be ignored entirely, even though
  // `dsense init` writes it into every generated config.
  const configPackName = config?.policyPack;
  const resolvedPackName =
    packName && isValidPolicyPack(packName)
      ? packName
      : configPackName && isValidPolicyPack(configPackName)
        ? (configPackName as PolicyPackName)
        : DEFAULT_POLICY_PACK;
  const pack = getPolicyPack(resolvedPackName);

  const effectiveConfig: EffectiveConfig = {
    failThreshold:
      config?.failOn?.minHighestRisk ?? config?.thresholds?.fail ?? pack.failOn.minHighestRisk,

    minBlockers: config?.failOn?.minBlockers ?? pack.failOn.minBlockers,

    severityCounts: {
      ...pack.failOn.severityCounts,
      ...config?.failOn?.severityCounts,
    },

    categoricalBlockers: config?.failOn?.categoricalBlockers ?? pack.failOn.categoricalBlockers,

    topN: config?.output?.topN ?? config?.topN ?? pack.defaults.topN,
    details: config?.output?.details ?? pack.defaults.details,

    weights: { ...pack.weights },
  };

  return { pack, effectiveConfig };
}

/**
 * Aggregate severity-count policy.
 *
 * Per-file rules cannot express "two HIGH files fail even though neither alone
 * crosses the threshold", so packs declare that as `failOn.severityCounts` and
 * it is evaluated here, once, over the whole run.
 *
 * ## Gated scores only
 *
 * `counts` MUST be derived from each file's `gatedRiskScore`, never its raw
 * `riskScore`. System invariant 1 is that PASS/FAIL depends only on the gated
 * score — a file with a high raw score built entirely from low-confidence
 * guesses must not fail the build. Passing raw-score severities here would
 * break that invariant (and its contract test).
 *
 * Thresholds are inclusive: `{ HIGH: 2 }` fails at two HIGH files.
 */
export function evaluateSeverityCountPolicy(
  severityCounts: SeverityCounts,
  counts: { CRITICAL: number; HIGH: number; MED: number; LOW: number },
): { shouldFail: boolean; reasons: string[] } {
  const reasons: string[] = [];

  const levels: Array<keyof SeverityCounts> = ['CRITICAL', 'HIGH', 'MED', 'LOW'];

  for (const level of levels) {
    const limit = severityCounts[level];
    if (limit === undefined) continue;
    if (counts[level] >= limit) {
      reasons.push(`${counts[level]} ${level} file(s) — policy fails at ${limit} (by gated score)`);
    }
  }

  return { shouldFail: reasons.length > 0, reasons };
}

/**
 * Apply category weights to a risk score
 */
export function applyWeights(
  baseScore: number,
  category: keyof CategoryWeights,
  weights: CategoryWeights,
): number {
  const weight = weights[category] ?? 1.0;
  return baseScore * weight;
}

/**
 * Get weight for a signal category
 */
export function getSignalCategoryWeight(signalId: string, weights: CategoryWeights): number {
  if (signalId.startsWith('sec-') || signalId.includes('security') || signalId.includes('xss')) {
    return weights.security;
  }
  if (
    signalId.startsWith('ssr-') ||
    signalId.includes('hydration') ||
    signalId.includes('boundary')
  ) {
    return weights.ssrBoundary;
  }
  if (signalId.includes('api') || signalId.includes('contract') || signalId.includes('export')) {
    return weights.apiContract;
  }
  if (
    signalId.startsWith('cor-') ||
    signalId.includes('correctness') ||
    signalId.includes('error')
  ) {
    return weights.correctness;
  }
  if (signalId.includes('perf') || signalId.includes('memo') || signalId.includes('render')) {
    return weights.performance;
  }
  if (
    signalId.startsWith('maint-') ||
    signalId.includes('complexity') ||
    signalId.includes('todo')
  ) {
    return weights.maintainability;
  }
  if (signalId.includes('npm') || signalId.includes('dependency') || signalId.includes('supply')) {
    return weights.supplyChain;
  }

  return 1.0;
}

/**
 * Format policy pack for display
 */
export function formatPolicyPackInfo(pack: PolicyPack): string {
  const lines = [
    `Policy Pack: ${pack.name}`,
    `  ${pack.description}`,
    '',
    '  Fail conditions:',
    `    - Highest risk >= ${pack.failOn.minHighestRisk}`,
    `    - Blockers >= ${pack.failOn.minBlockers}`,
  ];

  if (pack.failOn.severityCounts.CRITICAL) {
    lines.push(`    - CRITICAL files >= ${pack.failOn.severityCounts.CRITICAL}`);
  }
  if (pack.failOn.severityCounts.HIGH) {
    lines.push(`    - HIGH files >= ${pack.failOn.severityCounts.HIGH}`);
  }

  lines.push('');
  lines.push('  Category weights:');
  for (const [cat, weight] of Object.entries(pack.weights)) {
    const indicator = weight > 1 ? '↑' : weight < 1 ? '↓' : '→';
    lines.push(`    ${indicator} ${cat}: ${weight.toFixed(1)}`);
  }

  return lines.join('\n');
}
