# Changelog

All notable changes to DiffeSense will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.7.0]

Reliability release. Detection was largely working; the parts that turn
detection into a usable product were not. Six of the fixes below are cases
where a documented feature did nothing at all.

### Fixed

**Machine-readable output was unusable in CI**
- `--format json` and `--format markdown` no longer write human-readable lines
  to stdout. `Auto-detected scope: …`, `Using cached result …` and
  `Using policy pack …` now go to stderr. Previously any run without an
  explicit `--scope`, and every cache hit, produced unparseable JSON and put a
  stray line at the top of PR comments.
- `--quiet` no longer suppresses the machine payload. Combined with the above,
  there had been **no** flag combination that reliably produced valid JSON.
- Output is no longer truncated at the 64 KB pipe buffer. `process.exit()` ran
  before an async pipe write drained, so `dsense --format json | jq` silently
  lost everything past 64 KB on any non-trivial repository. Redirecting to a
  file happened to work, which is why it went unnoticed.
- `--determinism-check --format json` now emits one JSON document instead of
  two concatenated objects.
- A run with nothing to analyze now returns a valid payload instead of a
  human sentence.
- `files` in JSON output now contains every analyzed file. It was truncated to
  `topN` (5), hiding files from CI consumers while `summary.analyzedCount`
  still counted them. `summary.topN` reports the console noise budget instead.

**Blast radius reported 0 for almost every pull request**
- The dependency graph was built from the changed files only, so any importer
  outside the diff was invisible. It now spans the whole project (~40 ms per
  100 files; `--no-blast-radius` skips it). A file with 8 importers reported 0
  before this fix and reports 8 now.
- Graph keys are forward-slashed, so lookups match on Windows.

**Nothing acted on detected security defects**
- A file containing `eval(req.query.cb)`, a shell command built from request
  data and an XSS sink scored 7.6 raw / 5.6 gated — below the fail threshold of
  **every** policy pack. DiffeSense printed `HIGH 7.6/10` next to
  `PASS — No blocking issues found` and exited 0.
- High-confidence categorical security signals now block the merge regardless
  of score. See
  [Categorical Security Blockers](docs/PUBLIC_CONTRACT.md#categorical-security-blockers).

**Config settings were parsed, validated, then discarded**
- `mergeConfigs()` handled an allowlist of top-level keys and silently dropped
  the rest. `failOn`, `policyPack`, `detector` and `$schema` were all missing,
  so `failOn.minHighestRisk` in `.diffesense.yml` had no effect — despite being
  written into every config `dsense init` generates.
- `applyPolicyPack()` was called without the user config, so even a
  carried-through `failOn` would not have been read.
- `policyPack` declared in a config file is now honoured (CLI flag still wins).

**`failOn.severityCounts` was never enforced**
- `shouldFailAnalysis()` was dead code, so the enterprise pack's advertised
  "1 CRITICAL or 2+ HIGH" gate did nothing. Replaced with
  `evaluateSeverityCountPolicy()`, evaluated from gated scores to preserve the
  gated-score invariant, and wired into the fail decision.

**Cache returned stale results after a policy change**
- The cache key was built from CLI flags only. Editing `.diffesense.yml` to
  tighten policy and re-running returned the PASS cached under the old policy.
  The key now covers the config file's contents and the resolved fail policy.

**`dsense ci github` / `ci gitlab` generated broken workflows**
- The generated `jq` invocation was missing its closing quote and paren
  (`jq -r '.summary.exitCode`), a shell syntax error, and read a field that
  does not exist. Now `jq -r '.exitCode' report.json`.

**Detector bugs**
- `fetch(url).catch(handleError)` was reported as an unhandled promise:
  `hasCatch` was computed and then left out of the condition.
- Security patterns are matched against source with string literals and
  comments blanked out. DiffeSense used to flag its own
  `src/output/signalDescriptions.ts` for "Dynamic code execution" because it
  contains the literal `'eval() or new Function() executes arbitrary code'` —
  and once these signals could block, that false positive failed the build.
- Removed dead computations in the Electron, React Native and SSR detectors.

### Added
- Structured analysis warnings for recoverable analysis failures.
- Analysis health metadata with `healthy`, `degraded`, and `partial` states.
- `--verbose` diagnostics for warnings, health, file stats, and import
  resolution.
- `AnalysisResult.failReasons` — why a run failed, surfaced in the console
  banner, the Markdown PR comment, and JSON. A FAIL nobody can explain is a
  FAIL they disable.
- `AnalyzedFileResult.blockingSignalTypes` — the signal ids that cleared the
  confidence gate, also exposed in JSON.
- `failOn.categoricalBlockers` config key, and a `blockingSignalTypes` rule
  condition for confidence-aware rules.
- `tsconfig.test.json`; `npm run typecheck` now typechecks tests. Tests were
  never compiled, so several type-level contract tests had silently stopped
  enforcing anything.

### Changed
- Console output prints relative paths instead of absolute ones, matching the
  JSON and Markdown formatters and the documentation — and no longer leaking
  the developer's directory layout into CI logs.
- Console output shows the gated score next to the raw score when they diverge
  (`HIGH 7.6/10 (gated 5.6 for PASS/FAIL)`), so a `HIGH` beside a `PASS` is
  comprehensible.
- Docs corrected: `PUBLIC_CONTRACT.md` said MIT (it has been Apache-2.0 since
  1.5.1), advertised Top 3 (5 since 1.6.0), and linked a disabled Discussions
  page and a non-existent security address. `POLICY_PACKS.md` listed Top N as
  15/10/12. `ARCHITECTURE.md` was missing the cache, suppressions, confidence
  gate and five detectors, and claimed graph caching, streaming and
  parallelism that do not exist.
- `LIMITATIONS.md` documents the two gaps that matter most: keyword-based
  auth/payment detection is **not wired in**, and blast radius does not feed
  the score.

### Upgrade notes
- `--format json` consumers will now see **all** analyzed files in `files`
  rather than the first 5. Slice to `summary.topN` to restore the old shape.
- Runs that previously passed may now fail if the diff contains a
  high-confidence `eval()`, shell injection, SQL injection or install script.
  Set `failOn.categoricalBlockers: []` to opt out.
- `failOn` in a config file now takes effect. If you wrote one expecting it to
  work and it silently did not, it will start applying.

### Tests
- 503 passing tests, up from 438. New suites cover the machine-output
  contract (as a subprocess, since the bug was in stdout/stderr use), blast
  radius, categorical blockers, literal stripping, and cache invalidation.
- The `auth-critical` golden scenario asserted `riskScore >= 0` — true for
  every possible input — and computed a `hasRelevantSignals` flag it never
  asserted. Replaced with real assertions plus a new scenario that verifies a
  genuinely dangerous auth change blocks on all three packs.
- 0 ESLint problems (was 62 warnings, several of which pointed at real dead
  logic).

---

## [1.6.0] - Trust-First Release

### Added
- **Confidence Gate** - PASS/FAIL now depends on `gatedRiskScore` (high-confidence + high-impact only)
- **Suppressions** - `dsense suppress add/remove/list/clean` with expiry, glob matching, security friction
- **Cache** - File-based caching with stable config hashing (nested objects supported)
- **Golden Scenarios** - 4 real-world test fixtures (format-only, rename, auth, deps)
- **Output Snapshots** - Contract tests for console/JSON/markdown consistency

### Changed
- **topN=5** default across all policy packs (noise budget)
- **Default confidence = low** (trust-first: unknown signals don't block)
- Terminology: "blocking signals" → "high-impact signals" in CLI output
- Suppression precedence: local > global, more specific glob wins

### Fixed
- Cache hash now handles nested config objects correctly (`stableStringifyDeep`)
- `os.userInfo()` wrapped in try/catch for CI environments
- Windows path normalization in suppression glob matching

### Upgrade Notes
- PASS/FAIL now uses `gatedRiskScore` (not raw `riskScore`)
- Default confidence is conservative (`low`) - signals must prove they're high-confidence
- TOP 5 by default; use `--details` or `--top N` for more

---

## [1.5.1]  

### Changed

#### License
- **Switched to Apache-2.0** (from MIT) - Better for enterprise adoption with explicit patent grant

#### Documentation
- **Streamlined README** - 731 → 175 lines (75% reduction)
- Added **BRAND_GUIDELINES.md** - Clear name/logo usage policy without legal claims
- Added **SECURITY.md** - Responsible disclosure process via GitHub Security Advisories
- Added **RELEASE.md** - Release checklist and versioning policy
- Added **CODEOWNERS** - Review requirements for core areas
- Added **NOTICE** - Apache-2.0 standard copyright notice
- Removed placeholder emails, using real contact: banegrozdanovic@gmail.com

### Why This Update?

This patch ensures:
- Legal clarity for commercial users (Apache-2.0 is industry standard)
- Professional project structure (SECURITY, CODEOWNERS, etc.)
- Accurate contact information (no fake domains)
- Cleaner, more focused documentation

---

## [1.5.0]  

### 📦 Policy Packs - Enterprise-Ready Configuration

This release introduces **Policy Packs** - pre-configured policies for different use cases. Start in 60 seconds without configuring individual thresholds!

### Added

#### Policy Packs
- **enterprise** - Strict CI gating for quality/security (fail >= 7.5, 1 CRITICAL or 2+ HIGH)
- **startup** - Pragmatic defaults for fast-moving teams (fail >= 8.8, 1 CRITICAL)
- **oss** - Open-source friendly, focus on supply-chain (fail >= 9.2, focus security)

#### CLI Commands
- `--policy-pack <name>` - Select policy pack (enterprise|startup|oss)
- `dsense packs` - List available policy packs
- `dsense packs --details` - Show detailed pack configuration
- `dsense init --pack <name>` - Initialize config with specific pack
- `dsense init --json` - Create JSON config instead of YAML

#### Configuration
- `policyPack` field in config file
- `failOn.minHighestRisk` - Fail if highest risk exceeds threshold
- `failOn.minBlockers` - Fail if blocker count exceeds threshold
- `failOn.severityCounts` - Fail based on CRITICAL/HIGH/MED/LOW counts
- Category weights per pack (security, ssrBoundary, apiContract, etc.)

#### Documentation
- New `docs/POLICY_PACKS.md` - Complete policy pack documentation
- Updated CLI reference with policy pack options
- Updated README with quick start for policy packs

### Changed
- Default policy pack is `startup` (pragmatic, low noise)
- GitHub Actions template now uses enterprise pack by default
- `dsense init` generates policy-pack-aware configuration

### Example Usage

```bash
# Local development (auto-detect)
npx diffesense

# Enterprise CI gate
npx diffesense --policy-pack enterprise --format markdown --details

# OSS project
npx diffesense --policy-pack oss

# Initialize config
dsense init --pack enterprise --json
```

---

## [1.4.0]

### 🎯 Complete Signal Taxonomy - 220+ Signals

This release adds comprehensive signal coverage based on the enterprise signal taxonomy, covering all major risk categories for JavaScript/TypeScript projects.

### Added

#### Security Signals (SEC-001 to SEC-024)
- **sec-eval** - Dynamic code execution (eval/Function)
- **sec-xss-sink** - XSS vulnerabilities (innerHTML, dangerouslySetInnerHTML)
- **sec-command-injection** - Shell command injection risks
- **sec-hardcoded-secret** - Hardcoded credentials detection
- **sec-sql-injection** - SQL injection patterns
- **sec-ssrf** - Server-side request forgery
- **sec-prototype-pollution** - Object.assign with untrusted input
- **sec-weak-crypto** - MD5/SHA1 usage
- **sec-cors-wildcard** - Insecure CORS configuration

#### Correctness Signals (COR-001 to COR-018)
- **cor-unhandled-promise** - Promises without await/then
- **cor-swallowed-error** - Empty catch blocks
- **cor-any-type** - TypeScript any usage
- **cor-race-condition** - Mutable state in async context
- **cor-interval-no-clear** - setInterval without cleanup
- **cor-infinite-loop** - Loops without exit condition
- **cor-complex-regex** - ReDoS-prone regex patterns

#### Maintainability Signals (MAINT-001 to MAINT-016)
- **maint-todo-no-ticket** - TODO without issue reference
- **maint-commented-code** - Dead code in comments
- **maint-magic-numbers** - Unexplained numeric constants
- **maint-duplicate-code** - Repeated code patterns
- **maint-vague-error** - Error messages without context
- **maint-test-disabled** - Skipped tests detection

#### React Extended (12 new signals)
- **react-stale-closure** - Timer capturing stale state
- **react-set-state-unmounted** - Async setState after unmount
- **react-index-key** - Array index as key
- **react-derived-state** - useState from props anti-pattern
- **react-state-mutation** - Direct state mutation
- **react-set-state-render** - setState during render
- **react-context-value-inline** - Inline context value
- **react-listener-no-cleanup** - Event listener leak
- **react-timer-no-cleanup** - Timer leak
- **react-unstable-prop** - Inline object/array props
- **next-router-change** - Next.js navigation
- **next-gss-props** / **next-static-props** - Data fetching

#### Vue Extended (16 new signals)
- **vue-reactive-assign** - Object.assign on reactive
- **vue-props-destructure** - Destructuring without toRefs
- **vue-emit-change** - Component event contract
- **vue-shallow-reactive** - Shallow reactivity usage
- **vue-to-raw** - Escaping reactivity
- **vue-trigger-ref** - Manual reactivity trigger
- **vue-effect-scope** - Effect scope management
- **vue-template-heavy** - Complex template expressions
- **vue-pinia-store** / **vue-pinia-patch** / **vue-pinia-reset** - Pinia patterns
- **vue-vuex-mutation** / **vue-vuex-action** - Vuex patterns
- **vue-store-direct-mutation** - Anti-pattern detection

#### Angular Extended (18 new signals)
- **angular-module-imports/exports/providers** - Module wiring
- **angular-provided-in** - Service scope
- **angular-module-forroot/forchild** - Module configuration
- **angular-route-guard** - Auth guard changes (security)
- **angular-route-path** - URL route changes
- **angular-lazy-load** - Lazy loading configuration
- **angular-route-redirect** - Redirect configuration
- **angular-router-navigate** - Programmatic navigation
- **angular-route-params** - Route parameter access
- **angular-resolver** - Route data resolver
- **angular-zone** - NgZone manipulation
- **angular-change-detection** - CD strategy changes
- **angular-cdr-detectchanges/markforcheck** - Manual CD

### Changed

- Base detector now includes Security, Correctness, and Maintainability detection
- All framework detectors expanded with enterprise-grade coverage
- Signal descriptions expanded to 200+ entries

---

## [1.3.0]

### 🚀 Enterprise Edition - Full Ecosystem Coverage

This release transforms DiffeSense into a comprehensive change-risk intelligence platform covering **all major JavaScript/TypeScript ecosystems**.

### Added

#### New Detector Profiles
- **Svelte/SvelteKit** - Reactivity, stores, lifecycle, load functions, form actions
- **SSR/Isomorphic** - Next.js (App/Pages Router), Nuxt, Astro, hydration issues, env leakage
- **React Native/Expo** - Native modules, platform-specific code, navigation, performance
- **Electron/Tauri** - IPC security, context isolation, window management, native APIs

#### Expanded Node.js Detection
- **GraphQL** - Schema changes, resolvers, DataLoader, Apollo Server, directives
- **Realtime** - WebSocket server, Socket.io, SSE, PubSub, backpressure handling
- **BFF patterns** - API routes, middleware chains, database operations

#### Signal Descriptions (150+ signals)
- **New SSR signals**: `ssr-browser-api`, `ssr-hydration-date`, `ssr-env-leakage`, etc.
- **Svelte signals**: `svelte-reactive-side-effect`, `sveltekit-load`, `sveltekit-actions`
- **Mobile signals**: `rn-native-module`, `rn-flatlist-no-key`, `expo-camera`, `expo-location`
- **Desktop signals**: `electron-context-bridge`, `electron-node-integration`, `tauri-command`
- **GraphQL signals**: `graphql-mutation`, `graphql-dataloader`, `graphql-security`
- **Realtime signals**: `realtime-websocket-server`, `realtime-sse`, `realtime-backpressure`

### Changed

#### Auto-Detection (Enhanced)
- Smarter framework detection based on file patterns and imports
- Priority order: Desktop → Mobile → SSR → Framework → Node → Generic
- New `getDetectorProfileName()` for display purposes
- `getAvailableProfiles()` and `getProfileDescription()` helpers

#### CLI
- `--detector` flag now accepts: `svelte`, `ssr`, `react-native`, `electron` (in addition to existing)

### Coverage Matrix

| Ecosystem | Frameworks | Key Signals |
|-----------|-----------|-------------|
| Frontend SPA | React, Vue, Angular, Svelte | hooks, reactivity, lifecycle |
| SSR/Isomorphic | Next.js, Nuxt, SvelteKit, Astro | hydration, env leakage, server components |
| Backend | Express, Nest, Fastify | routes, middleware, auth |
| GraphQL | Apollo, type-graphql | schema, resolvers, N+1 |
| Realtime | WebSocket, Socket.io, SSE | connections, backpressure |
| Mobile | React Native, Expo | native modules, navigation |
| Desktop | Electron, Tauri | IPC, security, context isolation |

---

## [1.2.2]

### Added

#### Human-Readable Signal Descriptions (Enterprise-Grade)
- **Signal descriptions map** - 50+ signals now have human-readable titles, summaries, impact descriptions, and recommendations
- **Hybrid output format** - Default shows readable titles, `--details` shows technical IDs with explanations
- **Enriched JSON output** - New `signals[]` array with full metadata for CI/CD integrations

### Changed

#### Console Output
- **Default format** - Now shows human-readable signal names:
  - Before: `→ Behavioral: process-child, fs-sync (+3.0)`
  - After: `→ Behavioral: Spawns child processes  •  Sync file I/O  •  Export signature changed`
- **Details format** - Shows signal ID + explanation:
  - `→ Spawns child processes (process-child) → Code executes external commands or scripts`

#### Markdown Output
- **PR comments** - Human-readable signal titles in summary
- **Action Required section** - Detailed breakdown with full explanations

#### JSON Output
- **New `signals` field** per file with enriched data:
  ```json
  {
    "id": "fs-sync",
    "category": "behavioral",
    "title": "Sync file I/O",
    "summary": "Synchronous file operations block event loop",
    "impact": "Server hangs during I/O, poor performance",
    "recommendation": "Use async fs/promises API instead"
  }
  ```

### Why This Matters
- **Junior developers** can now understand what signals mean without documentation lookup
- **PM/QA** can read PR comments and understand risks
- **Senior developers** still have access to technical IDs in `--details` and JSON
- **CI/CD systems** can use enriched JSON for custom dashboards and alerts

---

## [1.2.1]

### Added
- **Clickable file paths** - Absolute paths in console output that can be clicked in most terminals to open files
- **Full risk reasons** - No more truncated "Why" column, all reasons are now displayed
- **Color-coded severity badges** - CRITICAL (red), HIGH (yellow), MED (cyan), LOW (gray) with background colors
- **Colored risk icons** - Red, yellow, blue dots for different risk categories (security, behavioral, style)
- **Improved "What You Should Do" section** - Clear actionable steps when high-risk files are detected

### Improved
- **Console output** - Professional layout with clear sections, dividers, and better visual hierarchy
- **Markdown output** - Enhanced PR comments with "What You Need To Do" section listing all risk reasons per file
- **Monorepo subdirectory detection** - Shows helpful message with git root path when running from subdirectory

### Changed
- **Output format** - Files now show full paths with severity badge, risk score, and all reasons on separate lines
- **Summary section** - Cleaner table-like format with aligned values

---

## [1.2.0]

### Added

#### Smart Scope Auto-Detection
- **Auto-detect mode** - Running `dsense` without `--scope` now intelligently detects:
  - If staged changes exist → uses `staged` scope
  - Else if working tree has changes → uses `working` scope  
  - Otherwise → uses `branch` scope (CI/PR mode)
- **`--scope working`** - New scope for analyzing uncommitted changes
- **Friendly fallback messages** - When `--scope branch` finds no commits but working tree is dirty, shows helpful tip

#### Testing
- **11 new E2E tests** - Comprehensive coverage for working/staged scope detection
- **Helper function tests** - `hasStagedChanges()`, `hasWorkingChanges()`, `autoDetectScope()`

### Changed
- **CLI help updated** - `--scope` now shows `(default: auto-detect)`
- **Documentation** - README, QUICK_START, CLI_REFERENCE updated with new scope options

### Developer Experience
- Local development is now seamless: just run `dsense` and it works
- Pre-commit hooks: `dsense --scope staged --quiet`
- CI/PR: `dsense --scope branch --base main`

---

## [1.1.1]

### Changed
- **README** - Added logo and centered header
- **Documentation** - Updated all output examples to v1.1.0 format

## [1.1.0]

### Added

#### Stable Programmatic API
- **`analyze()` function** - Pure, testable core API with structured result
- **Severity classification** - CRITICAL/HIGH/MED/LOW risk levels
- **Transparent tracking** - `ignoredFiles[]` with reasons, `warnings[]` collection
- **JSON schema v1.0.0** - Versioned contract in `docs/api-schema.json`

#### Professional Output Formats
- **Console** - Clean header, summary table, severity badges, deterministic sorting
- **Markdown** - GitHub/GitLab PR comments with collapsible sections, emoji badges
- **JSON** - Enterprise-grade with `schemaVersion`, `toolVersion`, `status` field

#### Testing & Reliability
- **226 tests** (12 new E2E integration tests)
- **Contract tests** - JSON schema validation, exit code mapping
- **E2E fixtures** - Real git repo scenarios (rename, config filtering, include flags)

#### Version Management
- **Centralized version** - `src/version.ts` as single source of truth
- **Build-time check** - Automated sync verification in `npm run build`
- **npm version hooks** - Auto-test and git push on version bump

### Changed
- **CLI refactored** - Now thin wrapper around `analyze()` (one pipeline, not two)
- **Exit codes clarified** - 0=PASS, 1=FAIL, 2=ERROR (no WARN status)
- **Formatters unified** - All accept `AnalysisResult` directly
- **Docs updated** - QUICK_START, OUTPUT_FORMATS, PUBLIC_CONTRACT synced

### Fixed
- **Duplicate warnings** - Removed double console output in CLI
- **Exit/status mapping** - Markdown now correctly shows FAIL for exit 1
- **Config file filter** - Already precise (regex-based, not substring)
- **Rename parsing** - Already correct (R100/C100 use new path)

### Documentation
- **Programmatic API** - README section with examples and contract table
- **API schema** - Formal JSON schema with severity enum
- **Output examples** - Professional snapshots for all formats

## [1.0.1]

### Changed
- **Package name** - Changed from `@diffesense/cli` to `diffesense` (unscoped package)
- Updated all documentation to reflect new package name

### Fixed
- npm publish now works without requiring organization scope

## [1.0.0]

### 🎉 Initial Release

First production-ready release of DiffeSense — Change-Risk Intelligence for JavaScript/TypeScript.

### Added

#### Core Features
- **Change-Risk Analysis Engine** - Analyzes Git diffs and calculates risk scores
- **Signal Detection System** - 30+ built-in signals across 3 classes (Critical, Behavioral, Maintainability)
- **Top N Output** - Default top 3 most risky files with rationale
- **Smart Ignore System** - Automatically ignores lockfiles, generated code, build output
- **Blast Radius Calculation** - Dependency graph analysis to identify impact
- **Policy Engine** - Configurable rules with severity levels (blocker/warn/info)

#### Framework Support
- Generic JavaScript/TypeScript detector
- React-specific patterns (hooks, effects, state)
- Vue.js patterns (reactivity, lifecycle)
- Angular patterns (dependency injection, decorators)
- Node.js patterns (async, error handling, security)

#### Profiles
- `minimal` - Baseline rules only
- `strict` - Stricter thresholds
- `react` - React-optimized
- `vue` - Vue-optimized
- `angular` - Angular-optimized
- `backend` - Node.js backend-optimized

#### CLI Commands
- `dsense` - Main analysis command
- `dsense init` - Create config file
- `dsense doctor` - Environment check
- `dsense config check` - Validate config
- `dsense config print` - Show effective config
- `dsense ci github` - Generate GitHub Actions workflow
- `dsense ci gitlab` - Generate GitLab CI job

#### Output Formats
- Console (default) - Human-readable terminal output
- Markdown - PR comment-ready format
- JSON - Machine-readable for CI/CD

#### Trust & Debugging
- `--determinism-check` - Verify reproducible results
- `--explain-ignore` - Show why files are ignored
- Exit code guarantees (0/1/2)
- Cross-platform hash normalization

#### Configuration
- `.diffesense.yml` / `.diffesense.json` support
- Zod schema validation
- Helpful error messages
- Deprecated field warnings
- CLI flag overrides

#### Actions & Ownership
- CODEOWNERS parser for reviewer suggestions
- Test runner detection (jest/vitest/mocha)
- Package manager detection (npm/yarn/pnpm/bun)
- Actionable recommendations per file

#### Plugin System
- Detector Plugin API v1
- API version compatibility checks
- Security warnings for external packs
- Built-in pack registry

### Documentation
- Comprehensive README with examples
- Public Contract document (exit codes, determinism, security)
- Detector reference guide
- Profile configuration guide
- CI integration templates

### Security
- Plugin security model with explicit warnings
- No auto-loading of external code
- API version enforcement

### Testing
- 196 unit and integration tests
- 100% critical path coverage
- Cross-platform compatibility (Windows, Linux, macOS)

---

## Future Releases

See [docs/STATUS.md](docs/STATUS.md) for roadmap.

### Planned for v1.1 (Q2 2026)
- AST-based detectors (higher confidence)
- TypeScript path alias resolution
- Baseline comparison (risk trends)
- Monorepo workspace support
- Blast radius caching

### Planned for v2.0 (Q3 2026)
- GitHub App / GitLab Bot
- Dashboard with historical trends
- ML-based calibration
- Premium profiles (enterprise, compliance)

---

[1.0.0]: https://github.com/djkepa/diffesense/releases/tag/v1.0.0
