# Roadmap

This document outlines the planned development direction for DiffeSense.

Phases are ordered by priority. Each phase builds on the previous one.

---

## Current State (v1.x)

DiffeSense currently provides:
- Regex-based signal detection for JS/TS files
- Class-based scoring (critical > behavioral > maintainability)
- Confidence gating to reduce false-positive noise
- Blast-radius estimation via regex-based import analysis
- Policy packs (startup, enterprise, oss)
- CLI with console, markdown, and JSON output
- Basic caching for repeat analysis

---

## Phase 1: Trust & Credibility (current)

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

**Still deferred (Phase 2B+):**
- Audit remaining silent catches outside the analyzer (determinism, CLI helpers)
- Negative patterns and detection accuracy work
- Precision/recall benchmark

---

## Phase 2: Detection Accuracy

**Goal:** Reduce false positives and make detection trustworthy enough for daily CI use.

- [x] Replace silent `catch {}` blocks with structured warning collection *(Phase 2A)*
- [x] Add `health` to AnalysisResult *(Phase 2A)*
- [x] Add `--verbose` flag for surfacing internal warnings *(Phase 2A)*
- [ ] Add negative patterns (e.g., don't flag `useEffect` in test files)
- [ ] Improve multi-line pattern matching for hooks detection
- [ ] Add false-positive suppression learning (track suppress frequency per signal)
- [ ] Build a precision/recall benchmark suite from 10+ real open-source PRs
- [ ] Track detection accuracy metrics in golden scenario tests

---

## Phase 3: Scoring Explainability

**Goal:** Users understand exactly why a file scored high and can tune behavior.

- [ ] Show top 3 contributing signals per file in default output
- [ ] Add full score breakdown to `--details` mode
- [ ] Expose `riskBreakdown` in JSON output
- [ ] Add `dsense explain <file>` command for deep-diving a single file
- [ ] Document how to tune thresholds for specific team needs
- [ ] Add score calibration against known-risky PRs

---

## Phase 4: Blast-Radius Reliability

**Goal:** Make dependency impact numbers trustworthy for real-world TypeScript projects.

- [ ] Read `tsconfig.json` paths for alias resolution
- [ ] Handle barrel files (index.ts re-exports)
- [ ] Track actual resolution success rate and expose in output
- [ ] Set confidence dynamically based on resolution rate
- [ ] Cache dependency graph with mtime-based invalidation
- [ ] Only build graph for files reachable from the changed set
- [ ] Support monorepo workspace references

---

## Phase 5: CI/PR Integration

**Goal:** First-class GitHub Actions integration that "just works."

- [ ] Create `action.yml` for a reusable GitHub Action
- [ ] Post markdown summary as PR comment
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
