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

- Auth boundaries, token handling, permissions
- Network calls, database queries, side effects
- Async patterns without error handling
- Deep nesting, large functions, high complexity
- Framework-specific anti-patterns (React hooks, Vue watchers, etc.)

Each signal has:

| Property | Description |
|----------|-------------|
| `id` | Unique identifier (e.g., `auth-boundary`, `network-fetch`) |
| `class` | `critical`, `behavioral`, or `maintainability` |
| `weight` | 0–1, how much this signal contributes to risk |
| `confidence` | `high`, `medium`, or `low` |
| `category` | `complexity`, `side-effect`, `async`, `signature`, `core-impact` |

### 2. Signal Classification

Signals are grouped into three classes with different scoring caps:

| Class | Max Contribution | Can Block? | Examples |
|-------|-----------------|------------|----------|
| **Critical** | Up to 5.0 points | Yes | Auth, payments, security, encryption |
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
```

---

## Known Limitations of the Scoring Model

1. **Weights are not calibrated against real outcomes.** The current weights (0.3–0.9) were set by judgment, not by analyzing a corpus of PRs that led to incidents.

2. **Blast radius is not incorporated into the risk score.** It's shown separately in the output but does not directly increase the score.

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
