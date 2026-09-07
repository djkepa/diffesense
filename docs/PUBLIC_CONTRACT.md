# DiffeSense Public Contract

**Version:** 1.1  
**Last Updated:** June 2026

This document defines the public contract for DiffeSense — what you can rely on when integrating it into your workflow.

---

## Exit Codes

DiffeSense uses standard Unix exit codes for CI integration:

| Exit Code | Status | Meaning | CI Behavior |
|-----------|--------|---------|-------------|
| **0** | ✅ PASS | No blockers found. Changes are within acceptable risk levels. | Pipeline continues, merge allowed |
| **1** | ❌ FAIL | One or more blockers detected. High-risk changes require attention. | Pipeline fails, merge blocked (if configured) |
| **2** | ⚠️ ERROR | Internal error (config invalid, git error, etc.) | Pipeline fails, investigate issue |

### Exit Code Guarantees

- **Deterministic**: Same input (diff + config) → same exit code
- **Stable**: Exit code logic will not change in minor/patch versions
- **Documented**: Any exit code change is a breaking change (major version bump)

---

## Status Levels: PASS / FAIL / ERROR

DiffeSense evaluates changes and assigns one of three statuses:

### ✅ PASS (Exit 0)
- **No blockers detected**
- May have info-level signals or low-risk files
- Safe to merge (within configured risk tolerance)

**Example:**
```
Status: ✅ PASS (exit code: 0)
Highest risk: 3.2/10
Blockers: 0
```

### ❌ FAIL (Exit 1)
- **One or more blockers detected**
- High-risk changes that should block merge
- Typically: critical signals (auth, payments, security)

**Example:**
```
Status: ❌ FAIL (exit code: 1)
Highest risk: 8.9/10
Blockers: 1
```

### ⛔ ERROR (Exit 2)
- **Internal error or invalid configuration**
- Analysis could not complete
- Investigate and fix before re-running

**Example:**
```
Status: ⛔ ERROR (exit code: 2)
Error: Not a git repository
```

---

## Signal Classes & Severity

DiffeSense uses a **class-based severity system** to prevent false positives:

### Signal Classes

| Class | Can Block? | Max Contribution | Examples |
|-------|-----------|------------------|----------|
| **Critical** | ✅ Yes | 5.0 | Auth boundaries, payment logic, security-sensitive code |
| **Behavioral** | ✅ Yes | 3.0 | Async patterns, error handling, conditional logic, API changes |
| **Maintainability** | ❌ **NEVER** | 1.0 | Nesting depth, file size, complexity metrics |

### Key Rule

**Maintainability signals can NEVER block your PR alone.**

This prevents scenarios like:
- ❌ "Merge blocked because of deep nesting"
- ❌ "Merge blocked because file is large"

Only **Critical** and **Behavioral** signals can produce blockers.

---

## Top N Selection (Default: Top 5)

### Why a small number?

Developers act on a handful of items in a PR review; a long list creates
decision paralysis. The default noise budget is **5** files (it was 3 before
v1.6.0). Override with `--top N`, or see everything with `--show-all`.

**This budget applies to human-facing output only.** `--format json` always
carries every analyzed file — see [Machine-Readable Output](#machine-readable-output).

### Selection Criteria

Files are ranked by:
1. **Risk Score** (highest first)
2. **Signal Class** (critical > behavioral > maintainability)
3. **Blast Radius** (more dependents = higher priority)
4. **Confidence** (high confidence signals prioritized)

### Rationale Output

DiffeSense explains **why** these files were selected:

```
Selection criteria: highest risk + critical class + high blast radius + high confidence
Next candidates: src/utils/helper.ts (5.7), src/config/env.ts (5.6)
```

This transparency builds trust.

---

## Categorical Security Blockers

Risk scoring is arithmetic: signals accumulate weight until a file crosses a
numeric threshold. That works for "how much attention does this file need", but
not for categorical risk.

Some patterns are defects in themselves, regardless of how many points the
surrounding file happens to collect. A file containing `eval(req.query.cb)`
scores well below every pack's fail threshold, and it is still a merge blocker.

### Guarantee

**A high-confidence signal on the pack's categorical list blocks the merge,
independent of the risk score.**

| Tier | Signals | Applied by |
|------|---------|-----------|
| **Tier 1** | `sec-eval`, `sec-command-injection`, `sec-sql-injection`, `sec-npm-script` | every pack |
| **Tier 2** | `sec-xss-sink`, `react-dangerous-html`, `sec-cors-wildcard`, `sec-weak-crypto` | `enterprise` |

### What is deliberately NOT on the list

Sensitivity signals — `auth-boundary`, `payment-logic`, `session-management`,
`token-handling` — mark code as *deserving careful review*, not as defective.
Escalating those would block every change under `auth/`, which is exactly the
noise the confidence gate exists to prevent. They raise the score and the
reviewer hints instead.

### Two safeguards against false positives

1. **High confidence only.** Escalation matches the confidence gate's
   high-impact set. `sec-command-injection` is high confidence only when the
   detector saw interpolated user input, so a hardcoded
   `execSync('git rev-parse HEAD')` stays advisory.
2. **Code only.** Security patterns are matched against source with string
   literals and comments blanked out, so a dangerous construct that only
   appears in a string or a comment is never escalated.

### Opting out

```yaml
failOn:
  categoricalBlockers: []          # disable escalation entirely
  # or replace the list:
  # categoricalBlockers: [sec-eval, sec-sql-injection]
```

---

## Aggregate Severity Counts

Some fail conditions cannot be expressed per file — "two HIGH files fail even
though neither alone crosses the threshold". Packs declare those as
`failOn.severityCounts`, evaluated once over the whole run.

Counts are always derived from each file's **gated** score, never the raw
score, so the invariant below holds. Thresholds are inclusive: `{ HIGH: 2 }`
fails at two HIGH files.

```yaml
failOn:
  severityCounts:
    CRITICAL: 1
    HIGH: 2
```

---

## Invariant: PASS/FAIL Depends Only on the Gated Score

The **raw** risk score is what the output displays. The **gated** score counts
only signals that cleared the confidence gate, and it is the only score that
can fail a build. A file whose high raw score comes entirely from
low-confidence guesses must never fail CI.

Because the two numbers differ, console output shows both whenever they
diverge:

```
 HIGH  7.6/10 (gated 5.6 for PASS/FAIL)
```

Every FAIL is accompanied by its reasons, in `failReasons` (JSON), in the
console banner, and in the Markdown PR comment.

---

## Machine-Readable Output

`--format json` and `--format markdown` are contracts for CI scripts, PR bots
and dashboards. The following is guaranteed:

- **stdout carries only the payload.** Progress and diagnostic lines
  (`Auto-detected scope: …`, `Using cached result …`, `Using policy pack …`)
  go to **stderr**. `dsense --format json | jq` and
  `dsense --format json > report.json` both work, with or without `--quiet`,
  on a cache hit or a cold run.
- **The payload is always emitted**, including when there is nothing to
  analyze and including under `--quiet`. A machine consumer never receives an
  empty body or a human sentence.
- **`--format json` emits exactly one JSON document**, `--determinism-check`
  included (its data is merged into the same object).
- **`files` contains every analyzed file**, sorted by severity — `topN` is a
  human noise budget and never truncates the machine payload.
  `summary.topN` reports what the console view would have shown.
- **Large payloads are complete.** Output is not truncated at the pipe buffer.

### File paths

Paths are always relative to the repository root, in every format, using
forward slashes on all platforms.

---

## Determinism Check (`--determinism-check`)

### What It Does

Outputs cryptographic hashes of:
- **Input Hash**: diff content + config + options
- **Output Hash**: analysis result (excluding timestamps)

### Why It Matters

**Trust in CI gates requires reproducibility.**

If DiffeSense says "risk = 7.2" today and "risk = 8.1" tomorrow for the **same diff**, trust is broken.

### Example Output

```
Determinism Check
=================
Input Hash:  e8c2546b65030d6d
Output Hash: a3f7d8e9c1b2a456

Details:
  Diff Hash:        abc123
  Config Hash:      def456
  Files Analyzed:   8
  Signals Detected: 12
```

### Guarantees

- **Cross-platform**: Same hash on Windows, Linux, macOS (newlines normalized)
- **Stable**: Same input → same hash (no timestamps, no random order)
- **Verifiable**: Run twice → same hashes

### When to Use

- **CI flakiness debugging**: "Why did the same PR fail today?"
- **Config changes**: Verify that config changes affect output as expected
- **Regression testing**: Ensure updates don't change behavior

---

## Plugin Security Model

### ⚠️ CRITICAL: Plugins Execute Code

**Detector packs are arbitrary code execution.**

When you load a plugin, it runs during analysis with full access to:
- File system (read)
- Your codebase
- Node.js runtime

### Safety Guarantees

1. **No Auto-Loading**: Plugins are NEVER loaded automatically
2. **Explicit Config**: Must be listed in `.diffesense.yml`
3. **Warning on Load**: Console warning when loading external packs
4. **API Version Check**: Incompatible plugins are rejected

### Safe Usage

✅ **DO:**
- Use official `@diffesense/*` packs
- Review plugin source code before use
- Pin plugin versions in config

❌ **DON'T:**
- Install plugins from untrusted sources
- Use plugins without reviewing code
- Auto-update plugins in CI without testing

### Example Warning

```
⚠️  Loading external detector packs. Packs execute code during analysis.
   Only use packs from trusted sources.
✓ Loaded detector pack: @diffesense/detector-pack-react v1.0.0
```

---

## Ignore System Transparency (`--explain-ignore`)

### Why Files Are Ignored

DiffeSense ignores files by default to reduce noise:

| Source | Examples | Override |
|--------|----------|----------|
| **ALWAYS** | Lockfiles, `node_modules`, build output | Cannot override |
| **DEFAULT** | Generated files, `.d.ts`, minified files | `overrideDefaults: true` |
| **TEST** | `*.test.ts`, `__tests__/` | `--include-tests` |
| **CONFIG** | `*.config.js`, `tsconfig.json` | `--include-config` |
| **USER** | Custom patterns in config | Remove from config |

### Transparency Guarantee

Run `dsense --explain-ignore` to see:
- Which files are ignored
- Why (which pattern matched)
- How to include them

**Example:**
```
✗ src/utils/helper.test.ts
  Source:  TEST
  Pattern: **/*.test.ts
  Reason:  Test file (excluded by default)
  Include: Use --include-tests flag
```

---

## Versioning & Breaking Changes

### Semantic Versioning

DiffeSense follows [SemVer](https://semver.org/):

- **Major (2.0.0)**: Breaking changes (exit code logic, signal classes, API)
- **Minor (1.1.0)**: New features (new detectors, new signals, new flags)
- **Patch (1.0.1)**: Bug fixes (no behavior change)

### What's Considered Breaking

- Exit code logic changes
- Signal class definitions
- Default ignore patterns (ALWAYS/DEFAULT)
- Config schema (removing fields)
- Plugin API changes

### What's NOT Breaking

- New detectors (can be disabled)
- New CLI flags (opt-in)
- Performance improvements
- Bug fixes that restore intended behavior

---

## Support & Feedback

- **Issues**: [GitHub Issues](https://github.com/djkepa/diffesense/issues)
- **Security**: see [SECURITY.md](../SECURITY.md) — please use
  [GitHub Security Advisories](https://github.com/djkepa/diffesense/security/advisories/new)
  rather than a public issue

---

## License

[Apache-2.0](../LICENSE) — see also [NOTICE](../NOTICE).

**Commercial use, modification, and distribution are permitted, with an
explicit patent grant.**

---

*This contract is versioned and changes are tracked in [CHANGELOG.md](../CHANGELOG.md).*

