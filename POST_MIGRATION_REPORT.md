# Post-Migration Report: `archpilot`

- **Repository name:** `archpilot`
- **Previous repository URL:** `https://github.com/jacob-git/archpilot`
- **Current repository URL:** `https://github.com/pallattu/archpilot`
- **Organization:** Pallattu (`https://github.com/pallattu`, domain: `https://pallattu.dev`, email: `opensource@pallattu.dev`)
- **Maintainer:** Jacob George
- **Migration status:** **Completed** (all repository-level changes and local validations succeeded; external governance and marketplace/consumer follow-ups documented below)

## Summary of Changes

### Git Remote Changes (**Completed**)
- Updated `origin` remote URL from `git@github.com:jacob-git/archpilot.git` to `git@github.com:pallattu/archpilot.git` (preserving SSH protocol).
- Verified connectivity via `git ls-remote origin HEAD` (`1ca3c7698dc70b13c9bd0619db91b25912b4e494	HEAD`) and `git branch -vv` (`main` tracks `origin/main`).
- Confirmed no submodules or `.gitmodules` exist.

### Files Modified and Configuration Changes (**Completed**)
Updated repository, homepage, issue tracker, action, plugin, badge, SARIF, and raw screenshot URLs from `jacob-git/archpilot` to `pallattu/archpilot`, while preserving individual author attribution (`Jacob George`), MIT license terms, package names (`@archpilot/core`, `archpilot`, `archpilot-studio`), and versions (`1.4.0`):

1. `.claude-plugin/marketplace.json`: Updated `homepage` and `repository` URLs; kept `owner.name` and `author.name` as `Jacob George`.
2. `.claude-plugin/plugin.json`: Updated `homepage` and `repository` URLs; kept `author.name` as `Jacob George`.
3. `README.md`: Updated MIT license badge link, GitHub Actions `uses: pallattu/archpilot@v1.4.0`, and `claude plugin marketplace add pallattu/archpilot`.
4. `packages/cli/package.json`: Updated `homepage`, `bugs.url`, and `repository.url`.
5. `packages/core/package.json`: Updated `homepage`, `bugs.url`, and `repository.url`.
6. `packages/core/src/diagrams.ts`: Updated generated `ARCHITECTURE.md` link to `https://github.com/pallattu/archpilot`.
7. `packages/core/src/formatters.ts`: Updated SARIF `tool.driver.informationUri` to `https://github.com/pallattu/archpilot`.
8. `packages/core/src/generators.ts`: Updated generated ArchPilot Score badge link to `https://github.com/pallattu/archpilot`.
9. `packages/vscode/README.md`: Updated 3 raw screenshot URLs (`https://raw.githubusercontent.com/pallattu/archpilot/main/docs/screenshots/*.png`) and repository/issue links.
10. `packages/vscode/package.json`: Updated `repository.url`, `bugs.url`, and `homepage`.

No lockfiles (`package-lock.json`) were modified; `package-lock.json` contains no GitHub repository dependencies.

## Remaining References to `jacob-git`

- `git grep -ni 'jacob-git'` returned **0 matches** in tracked repository files.

## Validation and Test Results

All validations ran after the final edit:

| Check | Status | Verified Result |
| --- | --- | --- |
| Reference re-scan (`git grep -ni 'jacob-git'`) | **Completed** | 0 matches |
| Remote connectivity (`git ls-remote origin HEAD`) | **Completed** | Resolved `1ca3c7698dc70b13c9bd0619db91b25912b4e494` |
| Production build (`npm run build`) | **Completed** | Built `@archpilot/core`, `archpilot`, `archpilot-studio` with 0 errors |
| Type checking (`npm run typecheck`) | **Completed** | Passed across all 3 workspaces (`tsc --noEmit`) |
| Unit tests (`npm test`) | **Completed** | 50 passed, 0 failed, 0 skipped (`node --test dist/test/*.test.js`) |
| Self-audit (`npm run audit:self`) | **Completed** | Overall Score: `100/100 (Grade A)` (95 files, 0 issues) |
| Non-publishing package check (`npm pack --dry-run -w @archpilot/core`, `npm pack --dry-run -w archpilot`) | **Completed** | `@archpilot/core@1.4.0` (133 files, 151.4 kB), `archpilot@1.4.0` (7 files, 17.0 kB) |
| VSIX file list check (`npx --yes @vscode/vsce ls` in `packages/vscode`) | **Completed** | Succeeded cleanly without modifying working tree |
| Live URL checks (`curl -sI`) | **Completed** | HTTP `200` for `https://github.com/pallattu/archpilot` and all 3 `raw.githubusercontent.com/pallattu/archpilot/main/docs/screenshots/*.png` assets |

## Findings by Classification

### Completed
- Git `origin` remote updated to `git@github.com:pallattu/archpilot.git` and verified.
- All 10 files with `jacob-git/archpilot` references remediated cleanly without changing package names, versions, dependencies, or author attribution.
- Full build, typecheck, 50-test suite, self-audit, package dry-runs, and live GitHub/raw asset URL checks passed.

### Manual Action Required
- **Organization profile metadata (`pallattu`):** Verified via `gh api /orgs/pallattu` that `name`, `blog`, and `email` are currently `null`. Set organization display name (`Pallattu`), URL (`https://pallattu.dev`), and email (`opensource@pallattu.dev`) in GitHub organization settings.
- **Organization domain (`https://pallattu.dev`):** `curl -sI https://pallattu.dev` returned HTTP `000` (connection failure). Configure DNS/hosting for `pallattu.dev` if it is expected to be live.
- **VS Code Marketplace / Open VSX (`Pallattu.archpilot-studio`):** Verified repo homepage points to `https://marketplace.visualstudio.com/items?itemName=Pallattu.archpilot-studio`. Republishing on the next release will update Marketplace repository/bugs/README links from `jacob-git/archpilot` to `pallattu/archpilot`.
- **Consumer migration notice:** Existing GitHub Action consumers using `jacob-git/archpilot@v1.4.0` and Claude Code plugin users who added `jacob-git/archpilot` should update to `pallattu/archpilot` (GitHub redirects may work temporarily, but explicit updates prevent breakage).

### Warning
- **Repository governance (verified via `gh api`):** `pallattu/archpilot` currently has no branch protection on `main`, `0` repository rulesets, `dependabot_security_updates: disabled`, `secret_scanning: disabled`, and `secret_scanning_push_protection: disabled`.
- **Organization security (verified via `gh api /orgs/pallattu`):** `two_factor_requirement_enabled` is `false`.
- **No CI workflows present:** `.github/workflows/` does not exist in `archpilot` (all checks currently run locally).

### Blocked / Could Not Be Inspected
- **Org Actions policies, org rulesets, and org GitHub Packages:** Could not be inspected via `gh api` because the active token lacks `admin:org` and `read:packages` scopes (HTTP 403).
- **External Marketplace / npm dashboards:** VS Marketplace / Open VSX publisher settings and npmjs.com org settings are external portals not directly inspectable from this workspace. (`npm view archpilot` and `npm view @archpilot/core` returned `404` on the public npm registry.)

### Not Applicable
- **npm OIDC Trusted Publishing:** Neither `archpilot` nor `@archpilot/core` is currently published to npm (`404` on `registry.npmjs.org`), and no npm publish workflow exists in `.github/workflows/`.
- **GitHub Pages / Cloudflare / Vercel / Netlify:** `has_pages: false`, no Pages workflow, and no external web hosting config exists in this repository.
- **Git submodules:** None present.

## Recommended Next Steps

1. Review the local diff (`git diff`) and commit with the suggested message:
   ```bash
   git add .claude-plugin README.md packages POST_MIGRATION_REPORT.md
   git commit -m "chore: complete post-migration cleanup for pallattu organization"
   ```
2. Push to `origin main` once reviewed.
3. Enable branch protection/rulesets, Dependabot security updates, and secret scanning push protection on `pallattu/archpilot`, and enable 2FA requirement and profile details (`Pallattu`, `https://pallattu.dev`, `opensource@pallattu.dev`) on the `pallattu` GitHub organization.
