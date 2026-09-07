# DiffeSense Architecture

## Project Structure

```
src/
├── analyzers/          # File analysis orchestration
│   ├── index.ts        # Main analyzer, project file enumeration
│   └── blastRadius.ts  # Dependency graph + dependent counting
│
├── cache/              # Result caching
│   ├── hash.ts         # Stable, deep config hashing
│   ├── storage.ts      # File-based cache store
│   ├── types.ts        # Cache key/entry types
│   └── index.ts        # Cache facade, key construction
│
├── cli/                # Command-line interface
│   └── dsense.ts       # CLI entry point, subcommands, CI templates
│
├── config/             # Configuration system
│   ├── schema.ts       # Zod schemas + defaults
│   ├── loader.ts       # Discovery, parsing, merging
│   └── index.ts        # Exports
│
├── core/               # Core logic
│   ├── analyze.ts      # Public analyze() — the stable programmatic API
│   ├── actions.ts      # Action generation
│   ├── codeowners.ts   # CODEOWNERS parsing
│   ├── confidenceGate.ts # Confidence-based signal gating
│   ├── determinism.ts  # Input/output hashing
│   ├── ignore.ts       # Ignore system
│   ├── severity.ts     # Score → severity mapping, sorting
│   ├── signalClasses.ts # Signal classification + class-based scoring
│   ├── suppressions.ts # Signal suppression store
│   ├── testRunner.ts   # Test runner detection
│   └── topN.ts         # Top N selection + rationale
│
├── git/                # Git integration
│   ├── diff.ts         # Diff retrieval, scope auto-detection
│   └── diffParser.ts   # Hunk parsing → changed ranges
│
├── output/             # Output formatters
│   ├── signalDescriptions.ts # Human-readable signal copy
│   └── formatters/
│       ├── dsConsole.ts  # Console output
│       ├── dsJson.ts     # JSON output (machine contract)
│       └── dsMarkdown.ts # Markdown output (PR comments)
│
├── patterns/           # Keyword pattern registry
│   ├── registry.ts     # DEFAULT_PATTERNS
│   └── index.ts        # Exports
│                       # NOTE: not currently reachable from getDetector();
│                       # see docs/LIMITATIONS.md
│
├── plugins/            # External detector packs
│   ├── types.ts        # Plugin types + API version
│   ├── loader.ts       # Explicit, opt-in loading
│   └── index.ts        # Exports
│
├── policy/             # Policy and rules
│   ├── engine.ts       # Rule evaluation → blockers/warnings
│   ├── loader.ts       # Profile rule loading
│   ├── criticalSignals.ts # Categorical security blockers (Tier 1/2)
│   ├── packs/          # Policy packs (enterprise/startup/oss)
│   └── profiles/       # Built-in rule profiles
│
├── signals/            # Signal detection
│   ├── types.ts        # Signal types
│   ├── index.ts        # Re-exports
│   └── detectors/      # Framework detectors
│       ├── base.ts     # Generic JS/TS + literal/comment stripping
│       ├── react.ts    # React patterns
│       ├── vue.ts      # Vue patterns
│       ├── angular.ts  # Angular patterns
│       ├── node.ts     # Node.js patterns
│       ├── svelte.ts   # Svelte patterns
│       ├── ssr.ts      # SSR boundary patterns
│       ├── reactNative.ts # React Native patterns
│       ├── electron.ts # Electron / Tauri patterns
│       ├── patternDetector.ts # Registry-driven detector (not wired in)
│       └── index.ts    # getDetector() dispatch + auto-detection
│
├── version.ts          # VERSION / SCHEMA_VERSION
└── index.ts            # Public API surface
```

## Data Flow

```
1. CLI Input
   ↓
2. Config resolution (config/) ── policy pack merge (policy/packs/)
   ↓
3. Cache lookup (cache/)  ── hit? return stored result
   ↓
4. Git Diff Parsing (git/)
   ↓
5. File Analysis (analyzers/)
   ├→ Signal Detection (signals/detectors/)
   ├→ Confidence Gate (core/confidenceGate.ts)
   ├→ Class-based Scoring (core/signalClasses.ts)
   └→ Suppressions (core/suppressions.ts)
   ↓
6. Dependency graph over the whole project (analyzers/blastRadius.ts)
   ↓
7. Policy Evaluation (policy/engine.ts)
   ├→ Categorical escalation (policy/criticalSignals.ts)
   └→ Aggregate severity counts (policy/packs/loader.ts)
   ↓
8. Health computation (core/analyze.ts)
   ↓
9. Output Formatting (output/formatters/)
   ↓
10. stdout = payload, stderr = diagnostics, process.exitCode
```

## Key Concepts

### Signals

Signals are risk indicators detected in code changes. Each signal has:
- **ID**: Unique identifier
- **Class**: critical | behavioral | maintainability
- **Severity**: blocker | warn | info
- **Confidence**: high | medium | low
- **Weight**: 0-1 (contribution to risk score)

### Two scores per file

- `riskScore` — every signal. This is what the output *displays*.
- `gatedRiskScore` — only signals that cleared the confidence gate. This is
  the only score that can fail a build (system invariant 1).

Keeping them separate is what lets the tool surface a low-confidence hunch
without failing CI on it. It also means the two numbers diverge, so the console
prints both when they do.

### Two ways to fail

1. **Score-based** — a rule matched (`policy/engine.ts`), or the aggregate
   severity-count policy tripped (`policy/packs/loader.ts`).
2. **Categorical** — a high-confidence security signal on the pack's
   escalation list (`policy/criticalSignals.ts`) blocks regardless of score.
   Arithmetic thresholds cannot express "an `eval()` on request data must never
   merge"; this can.

Both paths populate `result.failReasons`, so every FAIL is explainable.

### Policy Engine

Rules match a file's properties and assign a severity. Conditions can match on
the gated score, blast radius, path globs, signal ids, signal classes, or
`blockingSignalTypes` (signal ids that cleared the confidence gate):

```typescript
{
  id: 'critical-security-signal',
  when: { blockingSignalTypes: ['sec-eval', 'sec-sql-injection'] },
  then: { severity: 'blocker' },
}
```

Prefer `blockingSignalTypes` over `signalTypes` for anything that blocks —
`signalTypes` matches low-confidence guesses too.

### Profiles

Pre-configured rule sets:
- `minimal`: Baseline rules
- `strict`: Stricter thresholds
- `react`: React-optimized
- `vue`: Vue-optimized
- `angular`: Angular-optimized
- `backend`: Node.js backend-optimized

## Type Organization

Types are co-located with their features:
- `signals/types.ts` - Signal-related types
- `policy/engine.ts` - Policy types
- `config/schema.ts` - Config types
- `plugins/types.ts` - Plugin types

This follows the principle of **feature-based organization** rather than type-based.

## Extension Points

### 1. Custom Detectors

Add new signal detectors in `signals/detectors/`:
```typescript
export function detectCustomPattern(content: string): Signal[] {
  // Your detection logic
}
```

### 2. Custom Profiles

Add new profiles in `policy/profiles/`:
```typescript
export const customProfile: RulePreset[] = [
  // Your rules
]
```

### 3. Custom Formatters

Add new formatters in `output/formatters/`:
```typescript
export function formatCustom(result: EvaluationResult): string {
  // Your formatting logic
}
```

### 4. Plugin Packs

External detector packs via `plugins/` system.

## Design Principles

1. **Separation of Concerns**: Each module has a single responsibility
2. **Feature-based Organization**: Group by feature, not by type
3. **Explicit Dependencies**: No circular dependencies
4. **Type Safety**: Full TypeScript coverage
5. **Testability**: Pure functions where possible

## Performance Characteristics

What is actually true today:

- **Result caching** — a full analysis result is cached under a key covering
  HEAD sha, scope, tool version, resolved fail policy, the config file's
  contents, and the suppressions hash. Changing any of those re-analyzes.
- **Diff-focused analysis** — by default only changed line ranges (plus
  context) are scanned, not whole files.
- **Synchronous file reads** — both the analyzer and the dependency-graph
  builder read files one at a time.
- **Whole-project graph on every run** — roughly 40 ms per ~100 files;
  `--no-blast-radius` skips it.

Not implemented (contrary to earlier drafts of this document): graph caching,
streaming for large diffs, and parallel file analysis.

## Known Structural Gaps

- **`patterns/registry.ts` is unreachable.** `getDetector()` never
  instantiates `PatternDetector`, so the keyword patterns for
  `auth-boundary`, `payment-logic` and `permission-check` never fire. See
  [docs/LIMITATIONS.md](docs/LIMITATIONS.md#auth-and-payment-pattern-detection-is-not-wired-in).
- **The dependency graph is rebuilt every run.** Only finished results are
  cached, not the graph.
- **`config.ignore` has two accepted shapes** (array or object), narrowed at
  each use site rather than normalised once at the boundary.

## Future Improvements

- Wire the pattern registry in, with calibration
- Move to AST-based detection for critical signals
- Add TypeScript path alias and barrel resolution
- Cache the dependency graph with mtime invalidation
- Add monorepo workspace support

