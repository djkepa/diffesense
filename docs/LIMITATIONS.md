# Known Limitations

DiffeSense is an early-stage tool. This document describes its current limitations honestly so users and contributors can make informed decisions.

---

## Detection Is Regex-Based

All signal detection uses regular expressions matched against source code lines. This means:

**What works well:**
- Simple pattern matching (e.g., `useEffect(` without a dep array on the same line)
- Keyword detection (e.g., `eval(`, `innerHTML`, `fetch(`)
- Path-based classification (e.g., files in `auth/` or `payment/` directories)

**What does not work well:**
- Multi-line patterns that span several lines (e.g., a `useEffect` with the dep array 10 lines below)
- Distinguishing between production code and comments/strings
- Understanding scope, control flow, or dead code
- Detecting issues that require type information (e.g., whether a variable is user input)

**Impact:** False positives will occur. A `fetch(` in a comment or a test helper will still be flagged. The confidence gate reduces this noise but does not eliminate it.

**Planned improvement:** Phase 2 will add negative patterns and multi-line context windows. Longer-term, critical signals (auth, security) may use lightweight AST parsing.

---

## Blast-Radius Analysis Is Approximate

The blast-radius number ("X dependents") is calculated by:
1. Reading all project files
2. Extracting import/require statements via regex
3. Attempting to resolve relative import paths
4. Counting how many files directly or transitively import the changed file

**What is NOT resolved:**
- TypeScript path aliases (`@/components/...`, `~utils/...`)
- Barrel re-exports (`import { X } from './index'` where index re-exports from submodules)
- Dynamic imports with variables (`import(someVariable)`)
- Monorepo workspace references (`@myorg/shared-lib`)
- CSS module imports, SVG imports, JSON imports (non-JS)
- Webpack/Vite aliases configured outside tsconfig

**Impact:** The blast-radius number is an undercount for projects using aliases and barrels, and should be treated as a rough lower bound. Confidence is always reported as "medium" regardless of actual resolution quality.

**Planned improvement:** Phase 4 will read `tsconfig.json` paths, handle barrels, and dynamically report confidence based on actual resolution success rate.

---

## Scoring Is Not Calibrated

The risk score (0–10) is calculated from signal weights that were set by developer judgment, not by analyzing a corpus of real incidents. This means:

- There is no empirical evidence that a score of 8.0 corresponds to "actually risky" changes
- Weight values (0.3–0.9) are reasonable estimates but have not been validated
- Different codebases may need different thresholds to be useful
- The score should be treated as a relative signal ("this file is riskier than that one") rather than an absolute measure

**Planned improvement:** Phase 6 will validate scoring against real-world PRs that led to incidents and calibrate weights accordingly.

---

## Framework Detection Has Gaps

DiffeSense auto-detects frameworks (React, Vue, Angular, Node.js, Svelte) based on file extensions and import patterns. Limitations:

- **React:** Detection looks for `.tsx`/`.jsx` files or `from 'react'` imports. Files using React without explicit imports (e.g., with the new JSX transform) may not trigger React-specific detectors.
- **Vue:** Only `.vue` files and explicit Vue imports are detected. Composition API patterns in `.ts` files may be missed.
- **Angular:** Relies on `@angular/` imports and file naming conventions (`.component.ts`, `.service.ts`).
- **SSR:** SSR detection is basic and may not correctly identify all server-side rendering boundaries in complex setups.
- **Svelte:** Basic pattern matching only; SvelteKit-specific patterns are limited.

---

## No Test Coverage Awareness

DiffeSense does not know:
- Whether changed code is covered by tests
- Whether existing tests still pass
- Whether the changed code is behind a feature flag
- Whether the code is actually reachable in production

It treats all detected code equally regardless of test coverage.

---

## Performance on Large Repositories

Current performance characteristics:
- **File reading is synchronous** — the dependency graph builder reads all files sequentially
- **No incremental analysis** — every run re-analyzes all changed files from scratch
- **Full graph rebuild** — the dependency graph is rebuilt on every run (no caching of the graph itself)
- **Typical performance:** < 2 seconds for ~100 files, 5-10 seconds for ~500 files, potentially slower for larger repos

The cache module stores *analysis results* but not the dependency graph or parsed file data.

---

## CI Environment Limitations

- DiffeSense requires `fetch-depth: 0` in GitHub Actions to access full git history
- The tool reads environment variables for CI detection but does not post PR comments natively
- Exit codes work correctly for CI gating, but markdown output must be captured and posted manually
- No native GitHub Action exists yet (planned for Phase 5)

---

## Single-Language Focus

DiffeSense only analyzes JavaScript and TypeScript files. It will not:
- Detect issues in Python, Go, Rust, or other languages
- Analyze configuration changes in Terraform, Kubernetes, or Docker
- Understand cross-language dependencies (e.g., a JS frontend calling a Go backend API)

This is by design — focused tooling for the JS/TS ecosystem.

---

## Suppressions Are Local

The suppression system (`dsense suppress add <signal>`) stores data in local JSON files. There is no team-wide suppression sharing mechanism beyond committing the suppression file to version control.

---

## Internal Errors Are Surfaced Via `--verbose`

When DiffeSense cannot read a file, walk a directory, or build part of the dependency graph, it does not abort — it records a structured warning and continues. By default these warnings are hidden so output stays clean. If the analysis was anything other than fully healthy you will see a one-line hint:

```
Analysis health: degraded (1 warning(s)). Run with --verbose for details.
```

Pass `--verbose` to see per-warning details (code, phase, file, cause), or read `health` and `warnings` from the JSON output. See [ANALYSIS_HEALTH.md](ANALYSIS_HEALTH.md) for the full schema and status rules.

A `partial` health status means a large fraction of attempted files failed — treat the results as incomplete.

---

## Reporting Issues

If you encounter a false positive, false negative, or unexpected behavior:

1. Run with `--details` to see the full signal breakdown
2. Check if the signal can be suppressed: `dsense suppress add <signal-id>`
3. Open an issue with the signal ID, a code snippet, and why you believe the detection is wrong

This feedback directly improves detection accuracy.
