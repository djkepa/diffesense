/**
 * Categorical security blockers
 *
 * ## Why this exists
 *
 * Risk scores are arithmetic: signals accumulate weight until a file crosses a
 * numeric threshold. That works for "how much attention does this file need",
 * but it fails for categorical risk.
 *
 * Before this module, a single file containing `eval(req.query.cb)`, a shell
 * command built from user input, and an XSS sink scored 7.6 raw / 5.6 gated —
 * below the fail threshold of every policy pack. DiffeSense printed
 * `HIGH 7.6/10` and exited 0. The detection was correct; nothing acted on it.
 *
 * Some patterns are defects regardless of how many points the surrounding file
 * happens to collect. `eval()` on request data is not "5.6 out of 10 risky" —
 * it is a merge blocker. These signals are escalated to blockers directly,
 * bypassing the score.
 *
 * ## What is NOT in here
 *
 * Sensitivity signals (`auth-boundary`, `payment-logic`, `session-management`)
 * mark code as *deserving careful review*, not as defective. Escalating those
 * would block every change to every file under `auth/`, which is exactly the
 * noise the confidence gate exists to prevent. They keep raising the score and
 * the reviewer hints instead.
 *
 * The rule of admission is: **the pattern itself is the defect, independent of
 * surrounding context.**
 *
 * ## Confidence requirement
 *
 * Escalation matches against `blockingSignalTypes` — signals that cleared the
 * confidence gate as high-confidence. A medium-confidence guess never blocks.
 * `sec-command-injection`, for example, is only high confidence when the
 * detector actually saw interpolated user input; a hardcoded `execSync('git
 * rev-parse HEAD')` stays advisory.
 */

/**
 * Tier 1 — escalated by every policy pack.
 *
 * Arbitrary code execution and injection where the detector has confirmed
 * high confidence. There is no team culture in which these are acceptable to
 * merge unreviewed.
 */
export const TIER1_CATEGORICAL_BLOCKERS: readonly string[] = [
  'sec-eval', // eval() / new Function()
  'sec-command-injection', // shell command built from user input
  'sec-sql-injection', // query built from user input
  'sec-npm-script', // install/postinstall script — supply-chain RCE
];

/**
 * Tier 2 — escalated by stricter packs only.
 *
 * High-confidence and genuinely dangerous, but with legitimate uses that a
 * fast-moving team may accept knowingly (a trusted-HTML renderer, a permissive
 * CORS policy on a public read-only endpoint, a non-security hash).
 */
export const TIER2_CATEGORICAL_BLOCKERS: readonly string[] = [
  'sec-xss-sink', // innerHTML / insertAdjacentHTML
  'react-dangerous-html', // dangerouslySetInnerHTML
  'sec-cors-wildcard', // Access-Control-Allow-Origin: *
  'sec-weak-crypto', // MD5 / SHA-1 / createCipher
];

/**
 * The rule id used for escalated blockers.
 *
 * Stable and public: users suppress an individual signal with
 * `dsense suppress add <signal-id>`, and this id is what appears in JSON
 * output and PR comments.
 */
export const CRITICAL_SIGNAL_RULE_ID = 'critical-security-signal';

/**
 * Resolve the escalation list for a pack.
 *
 * `config` overrides the pack default entirely when provided, so a team can
 * opt out (`[]`) or add their own signal ids.
 */
export function resolveCategoricalBlockers(
  packBlockers: readonly string[] | undefined,
  configBlockers?: readonly string[],
): string[] {
  if (configBlockers !== undefined) return [...configBlockers];
  return [...(packBlockers ?? TIER1_CATEGORICAL_BLOCKERS)];
}
