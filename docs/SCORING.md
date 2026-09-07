# Scoring Model

This document explains how DiffeSense calculates risk scores for changed files.

---

## Overview

Each analyzed file receives a **risk score from 0 to 10**, where:

- **0–3**: Low risk. Routine changes, unlikely to cause issues.
- **4–6**: Moderate risk. Worth reviewing, but probably fine.
- **7–8**: High risk. Deserves careful review and testing.
- **9–10**: Critical risk. Likely to cause issues if merged without attention.

> **Important:** Risk scores are heuristic-based review signals, not guarantees. A score of 8.5 means "this file has patterns that historically correlate with risky changes" — not "this code is definitely broken."

---

## How Scoring Works

### 1. Signal Detection

Each changed file is scanned for **signals** — patterns that indicate potential risk:

- Security defects — `eval()`, shell/SQL injection, XSS sinks, weak crypto, secrets
- Network calls, storage, process spawning, other side effects
- Async patterns without error handling
- Deep nesting, large functions, high complexity
- Framework-specific anti-patterns (React hooks, Vue watchers, etc.)

> Auth-, payment- and permission-*keyword* detection is defined but not yet
> reachable from the default detector, so no such signal is emitted today.
> See [LIMITATIONS.md](LIMITATIONS.md#auth-and-payment-pattern-detection-is-not-wired-in).

Each signal has:

| Property | Description |
|----------|-------------|
| `id` | Unique identifier (e.g., `sec-eval`, `network-fetch`) |
| `class` | `critical`, `behavioral`, or `maintainability` |
| `weight` | 0–1, how much this signal contributes to risk |
| `confidence` | `high`, `medium`, or `low` |
| `category` | `complexity`, `side-effect`, `async`, `signature`, `core-impact` |

### 2. Signal Classification

Signals are grouped into three classes with different scoring caps:

| Class | Max Contribution | Can Block? | Examples |
|-------|-----------------|------------|----------|
| **Critical** | Up to 5.0 points | Yes | Injection, RCE, XSS sinks, secrets, encryption |
| **Behavioral** | Up to 3.0 points | Yes | Async, network, storage, events |
| **Maintainability** | Up to 1.0 points | No (advisory only) | Nesting, file size, parameters |

This means a file with *only* maintainability issues can never score above ~3/10 or cause a FAIL.

### 3. Weighted Summation

Within each class:

```
class_score = min(sum(signal.weight * class.weightMultiplier), class.maxContribution)
```

Weight multipliers:
- Critical: 1.5×
- Behavioral: 1.0×
- Maintainability: 0.5×

Final score:
```
total = critical_score + behavioral_score + maintainability_score
```

Capped at 10.0.

### 4. Confidence Gating

Not all signals contribute equally to pass/fail decisions:

| Confidence | Impact | Effect |
|------------|--------|--------|
| High + Critical/Behavioral | **Blocking** | Can cause FAIL exit code |
| Medium | **Advisory** | Shown in output, does not block |
| Low | **Filtered** | Hidden in default mode, shown with `--details` |

The **gated risk score** (used for pass/fail) only counts blocking signals. The **raw risk score** (shown in output) counts all signals.

Because the two differ, console output shows both whenever they diverge:

```
 HIGH  7.6/10 (gated 5.6 for PASS/FAIL)
```

Without that, a reader sees `HIGH 7.6/10` next to `PASS` and has no way to
know that only 5.6 of those points can affect the gate.

---

## Categorical Escalation (Bypasses the Score)

Arithmetic thresholds cannot catch categorical risk. A file containing
`eval(req.query.cb)`, a shell command built from request data and an XSS sink
scores 7.6 raw / 5.6 gated — below the fail threshold of every policy pack.
Detection was correct; the score simply could not express "this must not merge".

So a small, curated set of signals blocks the merge **regardless of score**,
when detected with high confidence:

| Tier | Signals | Applied by |
|------|---------|-----------|
| Tier 1 | `sec-eval`, `sec-command-injection`, `sec-sql-injection`, `sec-npm-script` | every pack |
| Tier 2 | `sec-xss-sink`, `react-dangerous-html`, `sec-cors-wildcard`, `sec-weak-crypto` | `enterprise` |

Sensitivity signals (`auth-boundary`, `payment-logic`, `session-management`)
are deliberately **not** on this list — they mark code as worth reviewing, not
as defective. See
[Categorical Security Blockers](PUBLIC_CONTRACT.md#categorical-security-blockers).

---

## Aggregate Severity Counts

Two HIGH files can fail a build even when neither alone crosses the threshold.
This is the one fail condition that cannot be expressed per file, so packs
declare it as `failOn.severityCounts` and it is evaluated once per run, from
gated scores.

---

## What the Score Does NOT Mean

- It does NOT mean the code is buggy or broken.
- It does NOT account for test coverage of the changed code.
- It does NOT know your team's context or domain expertise.
- It does NOT replace human judgment in code review.
- It does NOT guarantee that low-scoring files are safe.

---

## Tuning Thresholds

### Policy Packs

Policy packs set the FAIL threshold:

| Pack | Fail When |
|------|-----------|
| startup | Gated score ≥ 8.8 |
| enterprise | Gated score ≥ 7.5 OR 2+ HIGH files |
| oss | Gated score ≥ 9.2 |

Every pack also escalates its categorical blocker list, regardless of score.

### Custom Thresholds

Override via CLI:
```bash
dsense --threshold 7.0
```

Or in `.diffesense.yml`:
```yaml
failOn:
  minHighestRisk: 7.0
  minBlockers: 1
  severityCounts:
    HIGH: 2
  # Replace the pack's categorical list, or set [] to disable escalation
  # categoricalBlockers: [sec-eval, sec-sql-injection]
```

> `failOn` from a config file was silently ignored before 1.7.0 — the config
> loader dropped the key during merge. It is honoured now.

---

## Known Limitations of the Scoring Model

1. **Weights are not calibrated against real outcomes.** The current weights (0.3–0.9) were set by judgment, not by analyzing a corpus of PRs that led to incidents.

2. **Blast radius is not incorporated into the risk score.** It is shown
   separately in the output and in JSON, but does not increase the score.
   Weighting it would compound one uncalibrated number with another.

3. **No diminishing returns for repeated signals.** A file with 10 `network-fetch` signals will score higher than one with 1, even though the marginal risk doesn't increase linearly.

4. **Context-insensitive.** The scorer doesn't know if auth code is behind a feature flag, in a test helper, or in dead code.

5. **No history.** The scorer doesn't know if this file was changed 50 times this week (high churn) or hasn't been touched in a year.

See [LIMITATIONS.md](LIMITATIONS.md) for more details.

---

## Future Improvements

- Calibrate weights against a real-world corpus of incidents
- Incorporate blast radius into score calculation
- Add diminishing returns for repeated signals of the same type
- Add file history / churn signals
- Expose full score breakdown in `--details` and JSON output
