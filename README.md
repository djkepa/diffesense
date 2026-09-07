<div align="center">

<img src="https://i.ibb.co/gMvbdQNm/diffesense-logo-text.png" alt="DiffeSense Logo" width="180"/>

# DiffeSense

**Know your risk before you merge.**

A TypeScript-first CLI that identifies risky file changes in JavaScript/TypeScript pull requests.

[![npm version](https://img.shields.io/npm/v/diffesense.svg)](https://www.npmjs.com/package/diffesense)
[![CI](https://github.com/djkepa/diffesense/actions/workflows/ci.yml/badge.svg)](https://github.com/djkepa/diffesense/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/License-Apache%202.0-blue.svg)](https://opensource.org/licenses/Apache-2.0)

[Quick Start](#quick-start) · [How It Works](#how-it-works) · [Documentation](docs/) · [Limitations](docs/LIMITATIONS.md)

</div>

---

## Status

> **Early-stage, but honest about it.** DiffeSense is actively developed and used on real JS/TS codebases; it is not yet battle-tested at scale. Detection is regex-based, keyword-based auth/payment detection is **not yet wired in**, and scoring weights are not calibrated against real incidents — treat scores as a review signal, not an absolute truth. What *is* dependable: exit codes, the machine-readable output contract, and the categorical security blockers. Read [Limitations](docs/LIMITATIONS.md) before you gate CI on it.

---

## What Is This?

DiffeSense analyzes your changed files and helps identify **which ones deserve extra review attention** — and why.

It is not a linter. It does not check formatting or style. It looks at what your changes *do*: auth boundaries, API contracts, side effects, error handling, shared component changes, and dependency impact.

```
$ dsense

DiffeSense 1.7.0

 FAIL  1 blocking issue(s) detected
  ✖ src/auth/middleware.ts: critical-security-signal

TOP 1 RISKS

 HIGH  7.2/10 (gated 4.2 for PASS/FAIL)
src/auth/middleware.ts
  → Critical: Dynamic code execution  •  Command injection risk  •  XSS sink
  → Behavioral: Spawns child processes  •  LocalStorage access  •  Direct DOM manipulation
  → Style: TypeScript any  •  Potentially unused export
  ⚡ Blast radius: 8 dependent(s)

────────────────────────────────────────────────────────────
Files: 1/1  •  Risk: 7.2/10  •  Blockers: 1
Signals: 5 high-impact, 9 advisory, 1 filtered
────────────────────────────────────────────────────────────

→ What to do:
  1. Review the high-risk files listed above
  2. Run dsense --details for full breakdown
  3. Run npm test before committing
```

---

## Why I Built This

In large frontend and full-stack codebases, not every change carries the same risk.

A one-line change in an authentication middleware, payment flow, or shared API client can break dozens of dependents. A 500-line refactor of an isolated utility might be perfectly safe.

Code review tools don't surface this difference. DiffeSense was built to make risk visible before merge — helping developers and reviewers focus on the changes that actually matter.

---

## Quick Start

### Install

```bash
npm install -g diffesense
```

### Local Usage

```bash
dsense                           # auto-detect changes (staged > working > branch)
dsense --scope branch            # compare current branch to main
dsense --policy-pack enterprise  # stricter thresholds for CI
dsense --format json             # machine-readable output
dsense --details                 # full breakdown per file
```

### CI (GitHub Actions)

```yaml
name: DiffeSense
on:
  pull_request:
    branches: [main]

jobs:
  risk-check:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
      - run: npx diffesense@1.7.0 --policy-pack startup
```

Exit code `0` = pass, `1` = blockers found, `2` = internal error.

For a machine-readable report, `--format json` writes only JSON to stdout
(diagnostics go to stderr), so this is safe:

```bash
dsense --format json > report.json
jq -r '.status, .failReasons[]' report.json
```

`dsense ci github` generates a complete workflow with PR comments and a commit
status.

---

## Policy Packs

Pre-configured thresholds for different team contexts:

| Pack | Fails when | Best for |
|------|-----------|----------|
| **startup** (default) | Gated risk ≥ 8.8, or 1 CRITICAL file, or a Tier 1 security signal | Fast-moving teams, low noise |
| **enterprise** | Gated risk ≥ 7.5, or 2+ HIGH files, or a Tier 1 **or Tier 2** security signal | Strict CI gates |
| **oss** | Gated risk ≥ 9.2, or 1 CRITICAL file, or a Tier 1 security signal | Open-source projects |

Every pack blocks on Tier 1 security signals (`eval()`, shell injection, SQL
injection, install scripts) regardless of score — see
[Categorical Security Blockers](docs/PUBLIC_CONTRACT.md#categorical-security-blockers).

```bash
dsense --policy-pack enterprise
dsense init --pack enterprise     # generate config file
dsense packs --verbose            # show all pack details
```

---

## How It Works

1. **Detect changed files** — via `git diff` (branch, staged, working tree, commit, or range)
2. **Scan for risk signals** — regex-based pattern matching for auth, security, async, side effects, complexity
3. **Classify signals** — critical (auth/security) › behavioral (async/side-effects) › maintainability
4. **Gate by confidence** — only high-confidence + high-impact signals can cause FAIL
5. **Escalate categorical risk** — a high-confidence `eval()`, shell injection or SQL injection blocks the merge regardless of score ([why](docs/PUBLIC_CONTRACT.md#categorical-security-blockers))
6. **Estimate blast radius** — count how many files across the project import the changed file (regex-based, see [Limitations](docs/LIMITATIONS.md))
7. **Score and report** — weighted score 0–10, with reasons, suggested actions, and exit code

See [docs/SCORING.md](docs/SCORING.md) for full scoring model details.

---

## What It Detects

DiffeSense uses regex-based pattern matching to detect:

- **Security defects** — `eval()`/`new Function()`, shell and SQL injection, XSS sinks, weak crypto, permissive CORS, hardcoded secrets, risky install scripts
- **Side effects** — network calls, storage, timers, DOM manipulation, process spawning
- **Async patterns** — unhandled promises, missing error boundaries, effect cleanup
- **Complexity** — deep nesting, large files, high parameter counts, long functions
- **Framework patterns** — React hooks, Vue watchers, Angular subscriptions, Node.js middleware

Detection runs per-framework when auto-detected (React, Vue, Angular, Node.js, Svelte).

> **Note:** Detection is regex-based and will produce false positives. Security patterns are matched against code with string literals and comments stripped, and the confidence gate filters the rest, but results are review hints — not guarantees.
>
> **Not yet wired in:** keyword-based detection of auth boundaries, payment logic and permission checks. The patterns exist in `src/patterns/registry.ts` but are not reachable from the default detector, so a change to `src/auth/login.ts` gets no auth-specific signal today. See [Limitations](docs/LIMITATIONS.md) and [Roadmap](docs/ROADMAP.md).

---

## Documentation

| Guide | Description |
|-------|-------------|
| [Quick Start](docs/QUICK_START.md) | Get started in 5 minutes |
| [CLI Reference](docs/CLI_REFERENCE.md) | All commands and options |
| [Scoring Model](docs/SCORING.md) | How risk scores work |
| [Policy Packs](docs/POLICY_PACKS.md) | Enterprise/Startup/OSS configs |
| [Detectors](docs/DETECTORS.md) | Signal reference |
| [Output Formats](docs/OUTPUT_FORMATS.md) | Console, Markdown, JSON |
| [Limitations](docs/LIMITATIONS.md) | Known limitations and caveats |
| [Analysis Health](docs/ANALYSIS_HEALTH.md) | `--verbose` diagnostics and structured warnings |
| [Roadmap](docs/ROADMAP.md) | What's planned |

---

## Programmatic API

```typescript
import { analyze } from 'diffesense';

const result = await analyze({
  cwd: '/path/to/repo',
  scope: 'branch',
  base: 'main',
});

if (result.exitCode === 1) {
  for (const reason of result.failReasons) {
    console.log('FAIL:', reason);
  }
}

for (const file of result.files) {
  // gatedRiskScore is the number that decides PASS/FAIL; riskScore is displayed.
  console.log(`${file.path}: ${file.riskScore}/10 (gated ${file.gatedRiskScore})`);
}

if (result.health.status !== 'healthy') {
  console.warn('Analysis was incomplete:', result.health);
}
```

---

## Contributing

Contributions welcome. See [CONTRIBUTING.md](CONTRIBUTING.md).

---

## License

[Apache-2.0](LICENSE) — Free for commercial use, modification, and distribution.

See [SECURITY.md](SECURITY.md) for vulnerability reporting.

---

<p align="center">
  <sub>Built by <a href="https://github.com/djkepa">@djkepa</a>. If DiffeSense helps your team, consider giving it a ⭐</sub>
</p>
