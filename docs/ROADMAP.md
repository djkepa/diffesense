# Roadmap

This document outlines the planned development direction for DiffeSense.

Phases are ordered by priority. Each phase builds on the previous one.

---

## Current State (v1.7)

DiffeSense currently provides:
- Regex-based signal detection for JS/TS files, with string literals and
  comments stripped before matching security patterns
- Class-based scoring (critical > behavioral > maintainability)
- Confidence gating to reduce false-positive noise
- Categorical security blockers — a high-confidence `eval()`, shell injection
  or SQL injection blocks the merge regardless of score
- Aggregate severity-count fail policy (e.g. "2+ HIGH files")
- Explainable failures via `failReasons` in every output format
- Project-wide blast-radius estimation via regex-based import analysis
- Policy packs (startup, enterprise, oss), honoured from CLI *and* config file
- CLI with console, markdown, and JSON output; machine formats guaranteed
  parseable on stdout
- Result caching keyed on the resolved fail policy and config file contents
- Analysis health + structured warnings (`--verbose`)

**Not yet provided**, despite being described in earlier docs:
- Keyword-based auth / payment / permission detection (implemented in
  `src/patterns/registry.ts` but not reachable from the default detector)
- Blast radius as an input to the risk score
- A reusable GitHub Action

---

## Phase 1: Trust & Credibility — complete

**Goal:** Make the project honest, well-documented, and approachable for contributors.

- [x] README rewrite with honest positioning and clear example output
- [x] SCORING.md documenting the current scoring model
- [x] LIMITATIONS.md documenting known limitations
- [x] ROADMAP.md (this file)
- [x] ESLint + Prettier configuration
- [x] CI workflow (typecheck, lint, test)
- [x] Replace silent `catch {}` blocks with structured warning collection *(Phase 2A)*
- [x] Add `health` to AnalysisResult (files attempted/analyzed/failed, resolution rate) *(Phase 2A)*

### Phase 2 work deferred from Phase 1

The following error-handling improvements were targeted for Phase 2 and the first slice (**Phase 2A**) is now shipped:

**Structured warnings system — DONE in Phase 2A:**
- [x] Replace empty `catch {}` in `src/analyzers/blastRadius.ts` with `warnings.push()`
- [x] Replace empty `catch {}` in `src/analyzers/index.ts` (file loop and directory walk) with `warnings.push()`
- [x] Add `--verbose` flag that surfaces internal warnings grouped by phase
- [x] Track "files attempted vs. analyzed vs. failed" in `health`
- [x] Add `health` field to `AnalysisResult` (see [ANALYSIS_HEALTH.md](ANALYSIS_HEALTH.md))

**Delivered in 1.7.0 (Phase 2B):**
- [x] Machine-readable output contract — stdout carries only the payload,
      diagnostics on stderr, no truncation, always emitted
- [x] Blast radius computed over the whole project, not just the diff
- [x] Categorical security escalation, so detection actually gates
- [x] String-literal and comment stripping for security patterns
- [x] `failOn` / `policyPack` honoured from config files (the loader was
      dropping them)
- [x] Cache key covers the config file and the resolved fail policy
- [x] Tests are typechecked (`tsconfig.test.json`) — several type-level
      contract tests had silently stopped enforcing anything

**Still deferred (Phase 2C+):**
- Audit remaining silent catches outside the analyzer (determinism, CLI helpers)
- Wire in the pattern registry with calibration — see below
- Precision/recall benchmark

---

## Phase 2: Detection Accuracy

**Goal:** Reduce false positives and make detection trustworthy enough for daily CI use.

- [x] Replace silent `catch {}` blocks with structured warning collection *(Phase 2A)*
- [x] Add `health` to AnalysisResult *(Phase 2A)*
- [x] Add `--verbose` flag for surfacing internal warnings *(Phase 2A)*
- [ ] **Wire in `src/patterns/registry.ts`** — `auth-boundary`,
      `payment-logic`, `permission-check`, `security-sensitive`,
      `session-management`. These are `critical`-class, high-confidence,
      weighted up to 0.9, so switching them on shifts every score in every
      repository. Needs a calibration corpus first (Phase 6) or tightened
      patterns, otherwise it trades a known gap for unknown noise. **Top
      priority — it is the largest gap between what the README promises and
      what the tool does.**
- [ ] Multi-line string-literal and block-comment tracking (the current
      stripping is single-line only)
- [ ] Add negative patterns (e.g., don't flag `useEffect` in test files)
- [ ] Improve multi-line pattern matching for hooks detection
- [ ] Add false-positive suppression learning (track suppress frequency per signal)
- [ ] Build a precision/recall benchmark suite from 10+ real open-source PRs
- [ ] Track detection accuracy metrics in golden scenario tests

---

## Phase 3: Scoring Explainability

**Goal:** Users understand exactly why a file scored high and can tune behavior.

- [x] Show the gated score alongside the raw score when they diverge
- [x] Explain every FAIL via `failReasons`
- [ ] Show top 3 contributing signals per file in default output
- [ ] Add full score breakdown to `--details` mode
- [ ] Expose `riskBreakdown` in JSON output
- [ ] Add `dsense explain <file>` command for deep-diving a single file
- [ ] Document how to tune thresholds for specific team needs
- [ ] Add score calibration against known-risky PRs

---

## Phase 4: Blast-Radius Reliability

**Goal:** Make dependency impact numbers trustworthy for real-world TypeScript projects.

- [x] Build the graph over the whole project (was diff-scoped, reporting 0)
- [x] Report the real import resolution rate in `health`
- [ ] Read `tsconfig.json` paths for alias resolution
- [ ] Handle barrel files (index.ts re-exports)
- [ ] Track actual resolution success rate and expose in output
- [ ] Set confidence dynamically based on resolution rate
- [ ] Cache dependency graph with mtime-based invalidation
- [ ] Restrict the graph to files reachable from the changed set, once caching
      makes that safe
- [ ] Support monorepo workspace references

---

## Phase 5: CI/PR Integration

**Goal:** First-class GitHub Actions integration that "just works."

- [ ] Create `action.yml` for a reusable GitHub Action
- [x] Markdown output is safe to redirect and pipe (contract-tested)
- [x] `dsense ci github` generates a working workflow with PR comments and a
      commit status (its `jq` invocation was previously malformed)
- [ ] Post markdown summary as PR comment from a reusable action
- [ ] Support `GITHUB_STEP_SUMMARY` for native GitHub Actions output
- [ ] Add `--ci` flag that auto-detects CI environment
- [ ] Handle `GITHUB_TOKEN` for comment posting
- [ ] Test full CI flow in a real repository
- [ ] GitLab CI integration improvements

---

## Phase 6: Real-World Validation

**Goal:** Prove that DiffeSense catches real risks by validating against known incidents.

- [ ] Build a corpus of 10-20 real PRs where incidents occurred post-merge
- [ ] Run DiffeSense against those diffs and verify detection
- [ ] Track precision (% of flags that were real issues)
- [ ] Track recall (% of real issues that were flagged)
- [ ] Publish results transparently in documentation
- [ ] Add corpus tests to CI as regression gates

---

## Not Planned (Yet)

These features are explicitly deferred until the core is trustworthy:

- **AI/LLM-powered analysis** — adds non-determinism and latency
- **Web dashboard** — focus on CLI and CI first
- **Auto-fix suggestions** — the tool flags risk, it doesn't fix code
- **Non-JS/TS languages** — maintain focus on the JS/TS ecosystem
- **Git blame / historical analysis** — interesting but adds complexity
- **VS Code extension** — premature until detection accuracy is validated
