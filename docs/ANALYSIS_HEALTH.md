# Analysis Health

DiffeSense reports a `health` field on every analysis result so you can tell whether the numbers you are looking at are based on a complete analysis or a partial one. This is part of Phase 2A (structured warnings and observability).

## Why this exists

Previously, when DiffeSense failed to read a file, walk a directory, or build part of the dependency graph, it silently swallowed the error and continued. That kept the tool from crashing, but it also meant a "PASS" with risk 0.0 could mean either:

- "I analyzed everything and found nothing concerning", or
- "I crashed on every file and had nothing to report."

Those two outcomes should not look the same. `health` makes the difference visible.

## The health object

Every `AnalysisResult` now includes:

```ts
health: {
  status: 'healthy' | 'degraded' | 'partial';
  filesAttempted: number;
  filesAnalyzed: number;
  filesSkipped: number;   // file does not exist (e.g. deleted in diff) — expected
  filesFailed: number;    // read/parse/detector threw — unexpected
  warningsCount: number;
  importResolutionRate?: number; // 0..1; only set when imports were attempted
}
```

## Status rules

The status is computed deterministically:

1. If `filesAttempted === 0`: `healthy` (no work to fail at).
2. Else let `failureRate = filesFailed / filesAttempted`:
   - If `failureRate >= 0.25`: `partial`.
   - Else if `filesFailed > 0` or any warning has `severity: 'error'`: `degraded`.
   - Else: `healthy`.

`filesSkipped` is intentionally not penalised. Skipping a file because it does not exist on disk (deleted-in-diff, renamed, etc.) is expected behavior.

## Structured warnings

The result also includes a `warnings: AnalysisWarning[]` array. Each warning has:

```ts
{
  code: string;            // stable identifier, e.g. 'FILE_ANALYSIS_FAILED'
  message: string;         // human-readable, one line
  path?: string;           // file the warning relates to
  phase?: 'git' | 'diff' | 'file-analysis' | 'dependency-graph'
        | 'import-resolution' | 'detector' | 'config' | 'output';
  severity?: 'info' | 'warning' | 'error';
  recoverable?: boolean;   // did analysis continue past this issue?
  cause?: string;          // underlying error message, if any
}
```

Current warning codes:

| Code                          | Phase              | Severity | Meaning                                              |
| ----------------------------- | ------------------ | -------- | ---------------------------------------------------- |
| `CONFIG_WARNING`              | `config`           | `info`   | Non-fatal config issue (deprecated option, etc.)     |
| `FILE_ANALYSIS_FAILED`        | `file-analysis`    | `error`  | `readFileSync` or detector threw on a specific file. |
| `DIRECTORY_WALK_FAILED`       | `file-analysis`    | `warning`| `readdirSync` threw (permissions, broken symlink).   |
| `DEPGRAPH_FILE_READ_FAILED`   | `dependency-graph` | `warning`| Dependency-graph builder could not read a file.      |

The list is intentionally small in Phase 2A. Future phases will add more codes as we replace remaining silent-failure paths.

## Output

### Default console output

Stays quiet. If health is anything other than `healthy`, you get a single hint line:

```
Analysis health: degraded (1 warning(s)). Run with --verbose for details.
```

That's it. No noise for normal users.

### `--verbose` output

Adds a diagnostics block after the normal output:

```
Analysis Diagnostics
──────────────────────────────
  Health:              degraded
  Files attempted:     128
  Files analyzed:      127
  Files skipped:       0 (e.g. deleted)
  Files failed:        1
  Import resolution:   86% of relative imports resolved
  Warnings:            1

Warnings by phase
──────────────────────────────
  [file-analysis] (1)
    ✖ [FILE_ANALYSIS_FAILED] src/legacy/big.ts Failed to analyze file: src/legacy/big.ts
        cause: EISDIR: illegal operation on a directory, read
```

### JSON output

The JSON formatter always includes `warnings` and `health` at the top level, regardless of `--verbose`. CI scripts can use it without changing flags:

```json
{
  "health": {
    "status": "degraded",
    "filesAttempted": 128,
    "filesAnalyzed": 127,
    "filesSkipped": 0,
    "filesFailed": 1,
    "warningsCount": 1,
    "importResolutionRate": 0.857
  },
  "warnings": [
    {
      "code": "FILE_ANALYSIS_FAILED",
      "message": "Failed to analyze file: src/legacy/big.ts",
      "path": "src/legacy/big.ts",
      "phase": "file-analysis",
      "severity": "error",
      "recoverable": true,
      "cause": "EISDIR: illegal operation on a directory, read"
    }
  ]
}
```

## Using health in CI

Health is **informational**. DiffeSense does not currently fail a run because of `degraded` or `partial` status — that decision is yours.

A reasonable CI pattern:

```bash
dsense --format json > report.json
HEALTH=$(jq -r '.health.status' report.json)
if [ "$HEALTH" = "partial" ]; then
  echo "::warning::DiffeSense analysis was only partial — results may be incomplete"
fi
```

## What still gets silently ignored (Phase 2A scope)

This phase covered the three highest-value silent catches:

- file-analysis loop in `src/analyzers/index.ts`
- directory walker in `src/analyzers/index.ts`
- dependency-graph builder in `src/analyzers/blastRadius.ts`

Other catch-then-default paths (e.g., the determinism subcommand falling back to an empty diff string when `git diff` throws) are still silent. They will be migrated in Phase 2B as we audit the rest of the pipeline.
