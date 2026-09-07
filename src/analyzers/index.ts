import * as fs from 'fs';
import * as path from 'path';
import { detectSignals, DetectorProfile, DetectorOptions } from '../signals';
import { summarizeSignals, Signal, SignalSummary, ChangedRange } from '../signals/types';
import {
  classifySignals,
  calculateClassBasedRiskScore,
  getReasonChain,
  RiskScoreBreakdown,
} from '../core/signalClasses';
import {
  applyConfidenceGate,
  assignDefaultConfidenceAll,
  GatedSignals,
  GateStats,
} from '../core/confidenceGate';
import type { AnalysisWarning } from '../core/analyze';

export interface AnalyzedFile {
  path: string;
  riskScore: number;
  gatedRiskScore: number;
  blastRadius: number;
  signals: Signal[];
  gatedSignals: GatedSignals;
  summary: SignalSummary;
  evidence: Evidence[];
  riskReasons: string[];
  imports: string[];
  loc: number;
  changedLines?: number;
  isDiffAnalysis?: boolean;
  signalTypes: string[];
  riskBreakdown?: RiskScoreBreakdown;
  gateStats: GateStats;
}

export interface Evidence {
  line?: number;
  message: string;
  severity: 'error' | 'warning' | 'info';
  tag?: string;
}

export interface ProjectAnalysis {
  rootPath: string;
  analyzedFiles: AnalyzedFile[];
  dependencyGraph: Map<string, string[]>;
  isDiffAnalysis: boolean;
  /** Structured warnings collected during analysis (Phase 2). */
  warnings: AnalysisWarning[];
  /** Per-file counters used to compute analysis health. */
  stats: {
    filesAttempted: number;
    filesAnalyzed: number;
    filesSkipped: number;
    filesFailed: number;
  };
}

export interface ChangedFileDetail {
  path: string;
  status: 'added' | 'modified' | 'deleted' | 'renamed';
  ranges: ChangedRange[];
  totalLinesChanged: number;
  oldPath?: string;
}

export interface AnalyzeOptions {
  rootPath: string;
  includePatterns?: string[];
  excludePatterns?: string[];
  files?: string[];
  detectorProfile?: DetectorProfile;
  changedFileDetails?: ChangedFileDetail[];
  contextLines?: number;
  useClassBasedScoring?: boolean;
  includeTests?: boolean;
  includeConfig?: boolean;
}

export async function analyzeProject(options: AnalyzeOptions): Promise<ProjectAnalysis> {
  const {
    rootPath,
    detectorProfile = 'auto',
    changedFileDetails,
    contextLines = 5,
    useClassBasedScoring = true,
  } = options;
  const walkWarnings: AnalysisWarning[] = [];
  const filesToAnalyze = options.files || findSourceFiles(rootPath, options, walkWarnings);

  const changedRangesMap = new Map<string, ChangedRange[]>();
  if (changedFileDetails) {
    for (const detail of changedFileDetails) {
      const normalizedPath = detail.path.replace(/\\/g, '/');
      changedRangesMap.set(normalizedPath, detail.ranges);
    }
  }

  const analyzedFiles: AnalyzedFile[] = [];
  const dependencyGraph = new Map<string, string[]>();
  const warnings: AnalysisWarning[] = [...walkWarnings];
  const isDiffAnalysis = changedFileDetails !== undefined && changedFileDetails.length > 0;

  let filesAttempted = 0;
  let filesSkipped = 0;
  let filesFailed = 0;

  for (const filePath of filesToAnalyze) {
    filesAttempted++;
    const fullPath = path.isAbsolute(filePath) ? filePath : path.join(rootPath, filePath);

    if (!fs.existsSync(fullPath)) {
      filesSkipped++;
      continue;
    }

    try {
      const content = fs.readFileSync(fullPath, 'utf-8');
      const relativePath = path.relative(rootPath, fullPath).replace(/\\/g, '/');

      const changedRanges = changedRangesMap.get(relativePath);

      const detectorOptions: DetectorOptions = {
        changedRanges,
        contextLines,
      };

      const rawSignals = detectSignals(content, relativePath, detectorProfile, detectorOptions);

      const signalsWithConfidence = assignDefaultConfidenceAll(rawSignals);

      const gatedSignals = applyConfidenceGate(signalsWithConfidence);

      const signals = gatedSignals.all;

      let riskScore: number;
      let gatedRiskScore: number;
      let riskBreakdown: RiskScoreBreakdown | undefined;
      let riskReasons: string[];

      if (useClassBasedScoring) {
        const classified = classifySignals(signals);
        riskBreakdown = calculateClassBasedRiskScore(classified);
        riskScore = riskBreakdown.total;
        riskReasons = getReasonChain(classified, riskBreakdown);

        const gatedClassified = classifySignals(gatedSignals.blocking);
        const gatedBreakdown = calculateClassBasedRiskScore(gatedClassified);
        gatedRiskScore = gatedBreakdown.total;
      } else {
        const totalWeight = signals.reduce((sum, s) => sum + s.weight, 0);
        riskScore = Math.min(totalWeight * 2, 10);
        riskReasons = generateRiskReasons(signals);

        const gatedWeight = gatedSignals.blocking.reduce((sum, s) => sum + s.weight, 0);
        gatedRiskScore = Math.min(gatedWeight * 2, 10);
      }

      const summary = summarizeSignals(signals);

      const imports = extractImports(content);

      const evidence = signals.map((s) => ({
        line: s.lines[0],
        message: s.reason,
        severity: signalToSeverity(s.weight),
        tag: `${s.category}:${s.id}`,
      }));

      const signalTypes = [...new Set(signals.map((s) => s.id))];

      const changedLines = changedRanges
        ? changedRanges.reduce((sum, r) => sum + r.lineCount, 0)
        : content.split('\n').length;

      analyzedFiles.push({
        path: relativePath,
        riskScore,
        gatedRiskScore,
        blastRadius: 0,
        signals,
        gatedSignals,
        summary,
        evidence,
        riskReasons,
        imports,
        loc: content.split('\n').length,
        changedLines,
        isDiffAnalysis: changedRanges !== undefined,
        signalTypes,
        gateStats: gatedSignals.stats,
        riskBreakdown,
      });

      dependencyGraph.set(relativePath, imports);
    } catch (err) {
      filesFailed++;
      const relativePath = path.relative(rootPath, fullPath).replace(/\\/g, '/');
      warnings.push({
        code: 'FILE_ANALYSIS_FAILED',
        message: `Failed to analyze file: ${relativePath}`,
        path: relativePath,
        phase: 'file-analysis',
        severity: 'error',
        recoverable: true,
        cause: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return {
    rootPath,
    analyzedFiles,
    dependencyGraph,
    isDiffAnalysis,
    warnings,
    stats: {
      filesAttempted,
      filesAnalyzed: analyzedFiles.length,
      filesSkipped,
      filesFailed,
    },
  };
}

function signalToSeverity(weight: number): 'error' | 'warning' | 'info' {
  if (weight >= 0.7) return 'error';
  if (weight >= 0.4) return 'warning';
  return 'info';
}

function generateRiskReasons(signals: Signal[]): string[] {
  const reasons: string[] = [];

  const byCategory = new Map<string, Signal[]>();
  for (const signal of signals) {
    const existing = byCategory.get(signal.category) || [];
    existing.push(signal);
    byCategory.set(signal.category, existing);
  }

  const complexity = byCategory.get('complexity') || [];
  if (complexity.length > 0) {
    reasons.push(`Complexity: ${complexity.length} indicator(s)`);
  }

  const sideEffects = byCategory.get('side-effect') || [];
  if (sideEffects.length > 0) {
    const ids = [...new Set(sideEffects.map((e) => e.id))];
    reasons.push(`Side-effects: ${ids.slice(0, 3).join(', ')}`);
  }

  const async = byCategory.get('async') || [];
  if (async.length > 0) {
    reasons.push(`Async patterns: ${async.length} detected`);
  }

  const signature = byCategory.get('signature') || [];
  if (signature.length > 0) {
    reasons.push(`Exports/signatures: ${signature.length} found`);
  }

  const changedLineSignals = signals.filter((s) => s.inChangedRange).length;
  if (changedLineSignals > 0) {
    reasons.push(`Changed lines: ${changedLineSignals} signal(s) in diff`);
  }

  return reasons;
}

function extractImports(content: string): string[] {
  const imports: string[] = [];

  const es6Pattern = /import\s+(?:(?:\{[^}]*\}|\*\s+as\s+\w+|\w+)\s+from\s+)?['"]([^'"]+)['"]/g;
  let match;
  while ((match = es6Pattern.exec(content)) !== null) {
    imports.push(match[1]);
  }

  const cjsPattern = /require\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
  while ((match = cjsPattern.exec(content)) !== null) {
    imports.push(match[1]);
  }

  const dynamicPattern = /import\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
  while ((match = dynamicPattern.exec(content)) !== null) {
    imports.push(match[1]);
  }

  return imports.filter((imp) => imp.startsWith('.') || imp.startsWith('/'));
}

/**
 * Enumerate every source file in the project, for dependency-graph purposes.
 *
 * This deliberately differs from the set of *analyzed* files:
 *
 * - Blast radius answers "who imports this file", so the graph must cover the
 *   whole project, not just the diff. Building it from the changed files alone
 *   reports 0 dependents for any file whose importers are outside the diff —
 *   i.e. almost every real pull request.
 * - Tests and config files are included. A change that breaks twelve test
 *   files has a blast radius of twelve; excluding them is a silent undercount.
 *
 * User `patterns.exclude` is still honoured so that vendored or generated
 * directories stay out of the graph.
 */
export function findProjectFiles(
  rootPath: string,
  options: { excludePatterns?: string[] } = {},
  warnings: AnalysisWarning[] = [],
): string[] {
  return findSourceFiles(
    rootPath,
    {
      rootPath,
      excludePatterns: options.excludePatterns,
      includeTests: true,
      includeConfig: true,
    },
    warnings,
  );
}

function findSourceFiles(
  rootPath: string,
  options: AnalyzeOptions,
  warnings: AnalysisWarning[] = [],
): string[] {
  const files: string[] = [];
  let excludePatterns = options.excludePatterns || [
    'node_modules',
    'dist',
    'build',
    '.git',
    'coverage',
  ];

  if (!options.includeTests) {
    excludePatterns = [...excludePatterns, '__tests__', '__mocks__'];
  }

  const fileOptions: AnalyzableFileOptions = {
    includeTests: options.includeTests,
    includeConfig: options.includeConfig,
  };

  function walk(dir: string): void {
    try {
      const entries = fs.readdirSync(dir, { withFileTypes: true });

      for (const entry of entries) {
        const fullPath = path.join(dir, entry.name);
        const relativePath = path.relative(rootPath, fullPath);

        if (excludePatterns.some((p) => relativePath.includes(p))) continue;

        if (entry.isDirectory()) {
          walk(fullPath);
        } else if (entry.isFile() && isAnalyzableFile(entry.name, fileOptions)) {
          files.push(relativePath);
        }
      }
    } catch (err) {
      const rel = path.relative(rootPath, dir).replace(/\\/g, '/') || '.';
      warnings.push({
        code: 'DIRECTORY_WALK_FAILED',
        message: `Failed to read directory: ${rel}`,
        path: rel,
        phase: 'file-analysis',
        severity: 'warning',
        recoverable: true,
        cause: err instanceof Error ? err.message : String(err),
      });
    }
  }

  walk(rootPath);
  return files;
}

interface AnalyzableFileOptions {
  includeTests?: boolean;
  includeConfig?: boolean;
}

function isAnalyzableFile(fileName: string, options: AnalyzableFileOptions = {}): boolean {
  const ext = path.extname(fileName).toLowerCase();
  const validExts = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'];

  if (!validExts.includes(ext)) return false;

  const lower = fileName.toLowerCase();

  if (lower.startsWith('.')) return false;

  if (!options.includeTests) {
    if (lower.includes('.test.') || lower.includes('.spec.')) return false;
  }

  if (!options.includeConfig) {
    if (
      lower.match(/^config\.(js|ts|mjs|cjs)$/) ||
      lower.match(/\.(config|rc)\.(js|ts|mjs|cjs|json|yml|yaml)$/)
    ) {
      return false;
    }
  }

  return true;
}

export { calculateBlastRadius, BlastRadiusResult } from './blastRadius';
