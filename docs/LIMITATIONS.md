# Known Limitations

DiffeSense is an early-stage tool. This document describes its current limitations honestly so users and contributors can make informed decisions.

---

## Detection Is Regex-Based

All signal detection uses regular expressions matched against source code lines. This means:

**What works well:**
- Simple pattern matching (e.g., `useEffect(` without a dep array on the same line)
- Keyword detection (e.g., `eval(`, `innerHTML`, `fetch(`)

**What does not work well:**
- Multi-line patterns that span several lines (e.g., a `useEffect` with the dep array 10 lines below)
- Understanding scope, control flow, or dead code
- Detecting issues that require type information (e.g., whether a variable is user input)
- Path-based classification. Files under `auth/` or `payment/` get no special
  treatment today — see [Auth and Payment Pattern Detection Is Not Wired In](#auth-and-payment-pattern-detection-is-not-wired-in).

**Partially addressed — strings and comments.** Security patterns (`sec-*`,
the ones that can block a merge) are matched against source with single-line
string literals and comments blanked out, so a dangerous construct that only
*appears* in a string or comment is not flagged. This was not cosmetic:
DiffeSense used to fail its own build because
`src/output/signalDescriptions.ts` contains the literal
`'eval() or new Function() executes arbitrary code'`.

The stripping is deliberately lightweight. It does **not** track a template
literal or block comment spanning several lines, so `eval(` inside a multi-line
template string can still be flagged. Non-security detectors still match raw
lines.

**Impact:** False positives will still occur. A `fetch(` in a test helper is
still flagged. The confidence gate reduces the noise but does not eliminate it.

**Planned improvement:** Phase 2 will add negative patterns and multi-line
context windows. Longer-term, critical signals may use lightweight AST parsing.

---

## Blast-Radius Analysis Is Approximate

The blast-radius number ("X dependents") is calculated by:
1. Enumerating every source file in the project — including tests, and honouring
   your `patterns.exclude`
2. Extracting import/require statements via regex
3. Attempting to resolve relative import paths
4. Counting how many files directly or transitively import the changed file

**Fixed in 1.7.0:** the dependency graph used to be built from the *changed*
files only, so any importer outside the diff was invisible and blast radius
reported 0 for almost every real pull request. The graph now spans the whole
project. Cost is roughly 40 ms on a ~100-file repository; `--no-blast-radius`
skips it.

**Test files count as dependents.** A change that breaks twelve test files has
a blast radius of twelve. Excluding them would be a silent undercount.

**What is NOT resolved:**
- TypeScript path aliases (`@/components/...`, `~utils/...`)
- Barrel re-exports (`import { X } from './index'` where index re-exports from submodules)
- Dynamic imports with variables (`import(someVariable)`)
- Monorepo workspace references (`@myorg/shared-lib`)
- CSS module imports, SVG imports, JSON imports (non-JS)
- Webpack/Vite aliases configured outside tsconfig

**Impact:** The blast-radius number is an undercount for projects using aliases
and barrels, and should be treated as a lower bound. Confidence is always
reported as "medium" regardless of actual resolution quality — but
`health.importResolutionRate` in the JSON output tells you what fraction of
relative imports actually resolved, so you can judge for yourself.

**Planned improvement:** Phase 4 will read `tsconfig.json` paths, handle
barrels, cache the graph, and set confidence from the real resolution rate.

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
- **File reading is synchronous** — the dependency graph builder reads every
  project source file sequentially
- **Full graph rebuild** — the graph is rebuilt on every run; only finished
  analysis *results* are cached, not the graph or parsed files
- **Typical performance:** ~0.3 s on a ~100-file repository, a few seconds at
  ~500 files, slower beyond that

Because blast radius now walks the whole project rather than just the diff, a
very large monorepo pays for it on every run. Use `--no-blast-radius` if that
matters more than the dependent counts.

**Planned improvement:** Phase 4 will cache the graph with mtime-based
invalidation.

---

## CI Environment Limitations

- DiffeSense requires `fetch-depth: 0` in GitHub Actions to access full git history
- No reusable GitHub Action (`action.yml`) exists yet — planned for Phase 5.
  `dsense ci github` generates a complete workflow (PR comment, commit status,
  artifact upload) that you commit into your own repository
- The CLI does not call the GitHub API itself; comment posting is done by the
  generated workflow via `actions/github-script`
- `--format json` and `--format markdown` write only their payload to stdout;
  diagnostics go to stderr, so redirecting or piping either format is safe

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

## Auth and Payment Pattern Detection Is Not Wired In

This is the largest gap between what the tool advertises and what it does.

`src/patterns/registry.ts` defines keyword patterns for `auth-boundary`,
`payment-logic`, `permission-check`, `security-sensitive` and
`session-management`, each weighted 0.7–0.9 and classed `critical`. They are
implemented, and `src/signals/detectors/patternDetector.ts` can run them — but
`getDetector()` never instantiates that detector, so **none of these signals
are ever emitted**.

Concretely, today:

```ts
// src/auth/login.ts
export function authenticate(user) {
  return login(user);
}
```

produces `export-change` and `maint-unused-export`. No auth signal.

**Why it has not simply been switched on:** these are `critical`-class,
high-confidence patterns weighted up to 0.9, so enabling them shifts every
score in every repository at once — `auth-boundary` alone would add about 1.35
points to any file mentioning `login`. Turning that on without a calibration
corpus trades a known gap for unknown noise, and noise is what makes teams
disable a CI gate. It is the top item in [Phase 2](ROADMAP.md).

**What this means for you:** DiffeSense reliably finds security *defects*
(`eval`, injection, XSS sinks, weak crypto, secrets). It does not yet flag a
file as risky merely because it is authentication or payment code.

---

## Scoring Ignores Blast Radius

Blast radius is computed, displayed, and available in JSON, but it does not
feed into the risk score. A one-line change to a file with 200 dependents
scores the same as the same change to an isolated file.

This is deliberate for now — weighting it would compound one uncalibrated
number with another — but it means you should read blast radius yourself
rather than expecting the score to reflect it.

---

## Reporting Issues

If you encounter a false positive, false negative, or unexpected behavior:

1. Run with `--details` to see the full signal breakdown
2. Check if the signal can be suppressed: `dsense suppress add <signal-id>`
3. Open an issue with the signal ID, a code snippet, and why you believe the detection is wrong

This feedback directly improves detection accuracy.
