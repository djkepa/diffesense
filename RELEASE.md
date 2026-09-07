# Release Process

This document describes the release process for DiffeSense.

## Release Checklist

Before releasing a new version:

Run everything CI runs, in this order:

- [ ] `npm run typecheck` — src **and** tests (`tsconfig.test.json`)
- [ ] `npm run lint` — must be 0 errors and 0 warnings
- [ ] `npm run format:check`
- [ ] `npm test` — all suites green
- [ ] `npm run build` — also verifies `package.json` ↔ `src/version.ts`

Then:

- [ ] CHANGELOG.md has an entry, including **Upgrade notes** for any behavior
      change
- [ ] Docs updated for anything user-visible. The ones that go stale first:
      `README.md` (version in the example output), `docs/PUBLIC_CONTRACT.md`,
      `docs/POLICY_PACKS.md` (pack tables), `ARCHITECTURE.md`
- [ ] `docs/api-schema.json` matches `AnalysisResult`
      (`tests/apiSchema.contract.test.ts` enforces this)
- [ ] `npm pack --dry-run` — confirm only `dist/`, README and LICENSE ship
- [ ] Self-check: `node dist/cli/dsense.js --scope branch --base main`

---

## Version Bumping

Following [Semantic Versioning](https://semver.org/):

- **Patch** (x.y.0 → x.y.1): Bug fixes
- **Minor** (x.y.z → x.Y.0): New features, backward compatible
- **Major** (x.y.z → X.0.0): Breaking changes

```bash
# Update version in both files:
# - package.json
# - src/version.ts

# Build verifies sync automatically
npm run build
```

---

## Release Steps

```bash
# 1. Clean state + full verification
git status
npm run typecheck && npm run lint && npm run format:check && npm test && npm run build

# 2. Commit and tag (annotated, v-prefixed — matches existing tags)
git add -A
git commit -m "chore(release): prepare vX.Y.Z"
git tag -a vX.Y.Z -m "vX.Y.Z - Brief description"

# 3. Push and publish
git push origin main
git push origin vX.Y.Z
npm publish

# 4. Create the GitHub Release from the CHANGELOG entry
gh release create vX.Y.Z --title "vX.Y.Z" --notes-file <(sed -n '/## \[X.Y.Z\]/,/^---$/p' CHANGELOG.md)
```

> `npm publish` runs `prepublishOnly` (build + test) as a safety net, and
> `postversion` pushes commits and tags if you use `npm version`.

### Known gaps in past releases

- `v1.3.0` is on npm but has no git tag.
- No GitHub Releases have been published for any tag yet. Step 4 above closes
  that going forward; consider backfilling the existing tags.

---

## What Counts as Breaking?

- Removing CLI flags or commands
- Changing exit code semantics
- Changing JSON output structure
- Removing signals or changing their IDs
- Changing config file format

---

## Maintainers

- @djkepa (Branislav Grozdanovic)

---

*Last updated: June 2026*
