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

> **Early-stage.** DiffeSense is actively developed and used on real JS/TS codebases, but it is not yet battle-tested at scale. Detection is regex-based, blast-radius analysis has known limitations, and scoring should be treated as a review signal — not an absolute truth. See [Limitations](docs/LIMITATIONS.md) for details.

---

## What Is This?

DiffeSense analyzes your changed files and helps identify **which ones deserve extra review attention** — and why.

It is not a linter. It does not check formatting or style. It looks at what your changes *do*: auth boundaries, API contracts, side effects, error handling, shared component changes, and dependency impact.

```
$ dsense

DiffeSense v1.6.0  •  FAIL

┌─────────────────────────────────────────────────────────────┐
│ TOP 3 RISKS                                                 │
├─────────────────────────────────────────────────────────────┤
│                                                             │
│ CRITICAL  8.9/10                                            │
│ src/auth/middleware.ts                                      │
│   ⚠ auth-boundary signal (confidence: high)                │
│   ⚠ async error handling without catch                     │
│   ⚡ Blast radius: 12 dependents                           │
│   → Run: npm test -- --grep "auth"                         │
│   → Request review from: @security-team                    │
│                                                             │
│ HIGH  7.2/10                                                │
│ src/api/client.ts                                           │
│   ⚠ network-fetch with no error boundary                  │
│   ⚡ Blast radius: 6 dependents                            │
│   → Run: npm test -- --grep "api"                          │
│                                                             │
│ HIGH  6.8/10                                                │
│ src/components/Cart.tsx                                      │
│   ⚠ useEffect without dependency array                    │
│   ⚠ complex state shape                                   │
│   → Review component lifecycle                             │
│                                                             │
├─────────────────────────────────────────────────────────────┤
│ Summary: 8 files changed, 3 analyzed, 5 ignored            │
│ Highest risk: 8.9 │ Blockers: 1 │ Warnings: 2             │
│ Exit code: 1 (FAIL)                                        │
└─────────────────────────────────────────────────────────────┘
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
      - run: npx diffesense@latest --policy-pack startup
```

Exit code `0` = pass, `1` = blockers found, `2` = internal error.

---

## Policy Packs

Pre-configured thresholds for different team contexts:

| Pack | Fail Threshold | Best For |
|------|----------------|----------|
| **startup** (default) | Risk ≥ 8.8 | Fast-moving teams, low noise |
| **enterprise** | Risk ≥ 7.5, 2+ HIGH | Strict CI gates |
| **oss** | Risk ≥ 9.2 | Open-source projects |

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
5. **Estimate blast radius** — count how many files import the changed file (regex-based, see [Limitations](docs/LIMITATIONS.md))
6. **Score and report** — weighted score 0–10, with reasons, suggested actions, and exit code

See [docs/SCORING.md](docs/SCORING.md) for full scoring model details.

---

## What It Detects

DiffeSense uses regex-based pattern matching to detect:

- **Security-sensitive code** — auth boundaries, token handling, permissions, encryption
- **Side effects** — network calls, storage, timers, DOM manipulation, process spawning
- **Async patterns** — unhandled promises, missing error boundaries, effect cleanup
- **Complexity** — deep nesting, large files, high parameter counts, long functions
- **Framework patterns** — React hooks, Vue watchers, Angular subscriptions, Node.js middleware

Detection runs per-framework when auto-detected (React, Vue, Angular, Node.js, Svelte).

> **Note:** Detection is regex-based and will produce false positives in some cases. The confidence gate reduces noise, but results should be treated as review hints — not guarantees. See [Limitations](docs/LIMITATIONS.md).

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
  console.log('Blockers:', result.summary.blockerCount);
  for (const file of result.files) {
    console.log(`${file.path}: ${file.riskScore}/10 — ${file.riskReasons.join(', ')}`);
  }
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
