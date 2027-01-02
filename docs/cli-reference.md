# CLI and configuration reference

[Back to the README](../README.md)

Detailed setup, commands, settings, and troubleshooting for Zedbee.

- [Setup](#install)
- [Commands and local service](#commands)
- [Usage telemetry](#usage-telemetry)
- [Experimental programmatic API](#experimental-programmatic-api)
- [Staged code and CI comparisons](#exact-selected-content)
- [Configuration](#configuration)
- [Analyzer boundaries](#managed-analyzer-boundary)
- [Output and reports](#output)
- [Exit codes](#exit-codes)
- [Hooks](#hooks)
- [Cache and performance](#cache-and-performance)
- [Coverage](#current-coverage)
- [Troubleshooting](#troubleshooting)

## Install

Install the public beta from npm's `next` tag:

```bash
npm install --save-dev zedbee@next
```

Stage the configuration and the files you intend to commit before scanning.
Zedbee reads staged content, not later working-file edits. With nothing staged,
there is nothing to scan.

Run a scan directly:

```bash
npx zedbee scan
```

Interactive commands can show an `UPDATE AVAILABLE` notice after their result.
Zedbee checks npm's public `latest` release in a background process and caches
the result for a day; a newly discovered update appears on a subsequent run.
Only newer stable releases compatible with your Node.js version are suggested.
The notice provides a manual update command for the detected project package
manager. It never installs anything, changes scan results, or waits for npm.
Unpublished packages, offline checks, and cache failures are silent.

Set `ZEDBEE_NO_UPDATE_CHECK=1` or `NO_UPDATE_NOTIFIER=1` to disable both checking
and notices. CI, redirected output, JSON, and SARIF also disable both. See the
[privacy guide](privacy.md#update-notifications) for the network and cache details.

Scans never modify source files. `zedbee fix` is a separate, approval-gated
workflow that rescans current staged code, previews supported managed fixes, and
writes only working files. Zedbee never stages or commits. See the
[managed-fixes guide](managed-fixes.md).

For guided setup, preview the detected project, recommended policy, network use, and exact hook/config edits:

```bash
npx zedbee init
```

Nothing is written until the interactive confirmation. Automation can apply the same proposal with `--yes`; use `--format json` for a deterministic machine-readable preview/result.

## Usage telemetry

Usage metadata is enabled by default for local commands and CI. Disable it
before first use with `ZEDBEE_TELEMETRY_DISABLED=1` or `DO_NOT_TRACK=1`, or persist
a preference with `zedbee telemetry disable`. `zedbee telemetry enable` restores
the saved preference; environment disable overrides always win.

`zedbee telemetry status` explains the effective setting without creating state.
All three commands support `--format json` and are themselves untracked. The
setting belongs to the OS user, not the repository, and survives npm upgrades.
For disposable CI runners, set the disable variable at the pipeline level.

The same preference governs grouped exact-rule finding counts and AI tool
detection. Telemetry includes all supported tools detected in repository marker
names independently of any inferred invoking tool. Detection is scoped and
best-effort; no model attribution is collected. Source, paths and finding
messages are excluded. Details omitted by size or detection limits are marked.

CI usage is included and classified separately. Generic `CI` and GitHub/GitLab
flags are recognized; custom runners may set `ZEDBEE_TELEMETRY_CONTEXT=ci`.
See [privacy and data handling](privacy.md#usage-telemetry) for exact fields,
retention, delivery limits and deletion requests. These settings do not change
OSV scanning or update checks.

## Commands

Use `zedbee --version` (or `zedbee -V`) to print the version of the CLI you invoked.

| Command                 | Purpose                                                                                                                                                      |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `zedbee init`           | Recommend checks and safely add `.zedbeerc.jsonc` plus optional tracked or local pre-commit and pre-merge-commit hooks                                       |
| `zedbee hooks install`  | Activate the tracked hook files in this checkout after installation                                                                                          |
| `zedbee scan`           | Scan the exact index target, all current edits with `--working-tree`, or a committed target with `--base`, and return pass, blocked, or incomplete           |
| `zedbee fix`            | Rescan current staged code, preview managed formatting/lint/React fixes, and apply approved changes to working files only                                    |
| `zedbee checks`         | Explain every configured check, applicability, targets, engine/license, network use, and limitation without running analysis                                 |
| `zedbee doctor`         | Diagnose Git, Node, configuration, snapshots, workspaces, hooks, Secretlint, lockfile parsing, licenses, and bounded OSV connectivity without running a scan |
| `zedbee service status` | Inspect the current installation/runtime's local service without starting one                                                                                |
| `zedbee service stop`   | Stop this installation's service, including any scan using it, and wait for cleanup                                                                          |

`scan --no-service` and `fix --no-service` use a local executor that closes with the command. Ordinary commands acquire the service only when analysis is needed; empty-index scans and help do not start it. The service stops after five minutes with no active sessions, unless a command is still connected. `service status` and `service stop` support `--format json` for machine-readable state. A service failure makes analysis incomplete; it is never silently retried through another executor. When the temporary folder's path is too long for the service's socket, commands use a local executor from the start, and `zedbee doctor` says so.

Automatic human output may show how long a similar previous staged scan took. This is a past observation, not a deadline: cache state, project changes, and system load can change the duration. The local record contains a scope digest and duration, follows temporary report retention, and is skipped when caching is disabled. Machine output remains quiet.

`init` supports `--profile fast|recommended|thorough`, `--hook auto|tracked|husky|lefthook|simple-git-hooks|raw|none`, `--checks <comma-separated IDs>`, `--osv-unavailable block|warn`, `--formatting copy|project|managed|off`, `--trust prettier`, `--workflow github|none`, `--yes`, and text/JSON output. Interactive setup exposes check toggles, the formatting choice, the OSV outage choice, whether to install pre-commit and pre-merge-commit hooks, and an optional GitHub pull-request workflow. If no tracked hook setup is detected, choosing to install hooks also offers **Tracked—shared with teammates** or **Local—this checkout only**. For an existing Husky integration, setup offers ordinary refresh or explicitly tracked runtime files; ordinary refresh preserves the existing runtime policy. `scan`, `checks`, and `doctor` accept `--config <path>`.

With execution consent, `init --formatting copy` evaluates executable and shared Prettier configurations from one bounded working-copy capture, including declared installed dependency packages and their declared dependency closure. Relative shared references and nearest installed packages resolve from the containing config. Input fingerprints are checked again before setup writes; changes to any included input can require a new preview. Git metadata and common caches are excluded. Exceeding the capture bounds or using an unsupported dependency layout makes one-time import unavailable; choose managed settings or project formatting instead. See [local snapshot processing](privacy.md#local-snapshot-processing) for capture limits and the remaining trust boundary for arbitrary dynamic config reads.

Bare `zedbee fix` selects `formatting`, `lint`, and `reactCorrectness`; a named
selector limits the plan to that supported check. Interactive terminals preview
and request confirmation. Redirected and JSON use is preview-only unless
`--yes`, the automation approval flag, is present. Managed lint and React fixes
apply only exact reported official fixes; selected Prettier formatting runs
after them over each complete current working file, including unstaged work.
Warnings and blockers are both eligible. Suggestions and unsupported checks
remain manual. Review, stage, and rescan after applying; see the
[complete managed-fix contract](managed-fixes.md).

`zedbee doctor` defaults to responsive automatic output. Doctor uses the yellow Zedbee frame with one full-width `DOCTOR` panel in a wide interactive terminal. A narrow terminal, redirected output, CI environment, or `TERM=dumb` receives compact plain text instead. `zedbee doctor --format text` always forces the plain view, while `zedbee doctor --format json` is deterministic and ANSI-free. `--no-color` keeps an eligible framed layout but removes semantic status colors.

Doctor checks snapshot filesystem creation and cleanup separately from background-service execution. The service check starts or reuses the local service, opens a session, formats a small built-in JavaScript string, validates the result, then closes its session and connection. It does not send repository source to the service and leaves the reusable service running. Passing these checks does not establish that a full repository scan will succeed, including large analyzer results. If the service check fails, inspect `zedbee service status` and retry; `zedbee scan --no-service` bypasses the service.

`zedbee checks` uses the same responsive behavior. Checks uses the yellow Zedbee frame with one full-width `CHECKS` panel in a wide interactive terminal, showing each check's severity, applicability, engine, targets, execution details, network use, and limitations. Mixed managed/project formatting policies list every detected project root and Prettier version; JSON exposes the same inventory as `effectiveEngines`. `zedbee checks --format text` forces the complete plain view, while `zedbee checks --format json` keeps deterministic, ANSI-free machine output. Narrow terminals, redirected output, CI, and `TERM=dumb` use plain text; `--no-color` keeps an eligible framed layout without semantic colors.

## Experimental programmatic API

Zedbee's supported v1 interface is its command-line interface. The package also exports TypeScript and JavaScript functions for programmatic use, but that API is experimental: its names, types, and behavior may change between releases without the normal compatibility guarantees. Do not build a production integration around it yet. Feedback about intended API uses is welcome; see the package exports and generated declarations for the current surface.

`scan()` checks a repository and returns the same report as `zedbee scan --format json`. It closes everything it opens and never starts the shared analyzer service:

```js
import { scan } from "zedbee";

const report = await scan({ workingTree: true });
if (report.outcome !== "pass") {
  for (const finding of report.summary.findings) console.log(finding.message);
}
```

Every option is optional: `cwd` (any folder in the repository), `base`, `workingTree`, `config`, `timeout`, `trustPrettier`, `cache`, `signal` and `onEvent`. An `incomplete` outcome is never a clean scan. If a report says temporary snapshots could not be removed, follow its guidance instead of deleting them.

## Exact selected content

Zedbee treats the Git index as the proposed commit. If you stage a file and edit it again without staging the later edit, Zedbee scans the staged version. It materializes isolated baseline and target snapshots by reading the selected Git blobs directly, without checkout EOL conversion, smudge/process filters, or Git LFS materialization, and cleans them after proving execution has stopped. Unproved cleanup retains the snapshots and makes the scan incomplete. Source excerpts therefore come from the exact selected object bytes and line, never from a later working-tree edit.

`zedbee doctor` inspects configuration and environment without running a scan and, by default, inspects any project Prettier setup and saved consent as data only. The project-formatter readiness diagnostic passes if every required installation is available and has saved consent. Missing consent warns, and missing required installations fail. Pass `--trust prettier` to have its formatting probe run the project's installed Prettier through the same installation and snapshot resolution that scans use. `scan` and `fix` accept the same flag: it grants invocation-only consent so a fresh, trusted CI checkout can run project formatting without interactive init; a clean clone without the flag reports the formatting check incomplete instead of executing anything.

Doctor's `workspace-inspection` also performs a bounded, data-only check for installed package manifests for `@types/*` entries in staged workspace `dependencies` and `devDependencies`. It checks each discovered project and ancestor installations up to this checkout's root, so hoisted typings do not need a separate `node_modules` in every workspace. Missing declared typings or unsupported installation metadata produce a scoped warning with the package and workspace. Optional dependencies and peers are excluded. This checks installation presence, not package versions, declaration contents, all source imports, or whether every declared typing is needed by a scan. It neither executes project code nor contacts a service. Doctor has not run the selected HEAD/index compiler comparison; run `zedbee scan` to verify it.

A bare `zedbee scan`, along with `zedbee fix` and `zedbee checks`, reads repository configuration from the Git index. `zedbee scan --base <ref>` instead reads it from the committed target `HEAD`. In index mode, a newly staged `.zedbeerc.jsonc` takes effect immediately, while an unstaged or untracked copy cannot weaken the policy applied to staged code; when the selected source has no configuration, Zedbee uses the recommended defaults. `zedbee init` and `zedbee doctor` still inspect the working copy because they create or diagnose local configuration rather than judge a proposed commit.

### Scanning before staging

`zedbee scan --working-tree` compares `HEAD` with every current edit: staged, unstaged, and untracked files that Git does not ignore. Use it while you work, or before an agent finishes a task. A passing result says `Scan passed`, not `Commit allowed`, because the commit hook still checks the exact staged content.

The scan captures the files once, in a private temporary copy of the index and a private object folder. Your index, repository objects, and working files do not change, and edits made during the scan are not included. Git applies its usual content filters, as `git add` would. Repository configuration is read from the working tree, including an unstaged `.zedbeerc.jsonc`. Checks can reuse cached results when you later stage the same content.

- Nested Git repositories that are not registered as submodules are left out.
- A file that Git cannot read makes the scan incomplete.
- Unresolved merge conflicts must be resolved and staged first. During a merge, the edits are compared with every parent.
- Managed fix commands are not offered, because `zedbee fix` reads staged content.
- It cannot be combined with `--base` or `--merge`, and it sends no usage telemetry.

JSON and SARIF reports use `mode: "worktree"` where the format includes a mode.

### Committed branch scans in CI

An ordinary `zedbee scan` examines the Git index. A clean pull-request checkout therefore has zero index changes; it does not automatically scan the commits on the checked-out branch. Fetch the base branch history and request committed base mode explicitly:

```sh
git fetch --no-tags origin main
node ./node_modules/zedbee/dist/cli.js scan --base origin/main --format sarif > zedbee.sarif
```

Invoke the installed CLI from the repository root after installing dependencies in its owning project folder. For a `web/` installation, replace the command's CLI path with `./web/node_modules/zedbee/dist/cli.js`. Add `--trust prettier` when your reviewed CI workflow uses project formatting.

`--base <ref>` resolves the merge base of the locally available ref and committed `HEAD`, then scans only the committed changes from that merge base through `HEAD`. If the base branch advances after the feature branch splits, base-only commits are not treated as feature changes. The named ref and enough common history must already exist locally. Zedbee never fetches automatically; a shallow checkout without the required ancestry is incomplete and exits 2. On GitHub Actions, configure `actions/checkout` with `fetch-depth: 0`; elsewhere, fetch enough history before retrying.

### GitHub pull-request workflow setup

Interactive `zedbee init` offers **Add GitHub pull-request workflow**, initially off. Selecting it includes `.github/workflows/zedbee.yml` in the file review and the same transactional apply as configuration and hooks. Agents and automation can request it explicitly:

```bash
zedbee init --workflow github --yes
```

Omit `--yes` to preview the changes. `--workflow none` leaves workflows unchanged. Existing `zedbee.yml` or `zedbee.yaml` files are preserved; setup never replaces a maintained workflow. Commit the generated file to enable it in GitHub. To require its **Zedbee** check before merging, select that check in the repository's branch protection or ruleset settings.

The workflow checks out the PR's committed head with complete history and uses the PR base SHA for `--base` comparison. It runs on Ubuntu with Node 24, a read-only repository token, and no persisted checkout credentials. Project dependencies are installed in their detected lockfile folders; declared workspace members share their owner's installation, while independent nested projects install separately. npm, pnpm, Yarn, and Bun lockfiles use frozen/immutable installation. Projects without a lockfile receive a normal install. Package-manager versions come from `packageManager`, or from `devEngines.packageManager`. For pnpm, the version its lockfile records or needs comes next. Defaults are the Node-provided npm, pnpm 10.18.0, Yarn Classic 1.22.22, and Bun 1.5.0. An npm lockfile beside another manager's is ignored unless the project declares npm. Modern Yarn requires an exact declaration and uses a `node_modules` layout for analyzer resolution.

The generated file references an immutable commit of the maintained Action in the existing Zedbee repository. The Action installs the generating CLI's exact GitHub release version in a separate temporary tool folder, runs one committed scan with source excerpts disabled, writes a summary, and uploads the complete SARIF report even when findings block or analysis is incomplete. Exit 0 passes, 1 blocks on findings, and 2 fails for incomplete analysis. Uploading the report cannot turn a failed scan into a pass. Normal telemetry preferences and environment opt-outs still apply.

Dependency lifecycle scripts are disabled in the starter workflow; review and customize installation/build steps when a project needs them. Project formatting requires an explicit `trust-project-prettier: 'true'` Action input in a reviewed trusted workflow. Local formatter consent does not grant execution permission to CI. The workflow and Action respect the committed `.zedbeerc.jsonc`; no second set of check rules is generated.

The Action can also be called from an existing workflow. Its inputs are `version` (required exact GitHub release version), `base-ref` (defaults to the PR event's base SHA), `report-format` (`sarif` or `json`, default `sarif`), and `trust-project-prettier` (default `false`). Outputs are `report-path`, `exit-code`, and `outcome`. Call it after checkout/history, Node setup, and project dependency installation. See the [Action guide](https://github.com/zbiles/zedbee/tree/main/.github/actions/scan).

### Merge comparisons

During an in-progress merge, a bare `zedbee scan` compares one captured staged tree against every merge parent. The generated merge hook uses `zedbee scan --merge`, which requires valid parent metadata; it cannot be combined with `--base`. Automatic merge hooks use Git's incoming-parent environment because `MERGE_HEAD` is written later; manually completed merges use `MERGE_HEAD`. The report includes `mergeParents`, and only findings new against every parent block. Existing findings in either parent remain nonblocking, including diagnostics whose unchanged lines moved. A missing or incomplete parent comparison remains visible; it cannot be treated as a successful merge check. Unstaged edits cannot repair a staged merge finding.

Base mode is immutable by design. Both snapshots and `.zedbeerc.jsonc` come from commits: the target policy is read from `HEAD`, while staged, unstaged, and untracked source edits are ignored. The command does not change `HEAD`, refs, the index, or the working tree. It cleans its temporary committed-tree snapshots after success, failure, timeout, or cancellation once execution cleanup is proved; otherwise it retains them and reports incomplete. `zedbee fix --base` does not exist because managed fixes write reviewed working files from the staged-index workflow; a committed CI comparison is an inspection target, not a mutable fix target.

In index mode, an intent-to-add entry (`git add --intent-to-add`) supplies no staged file content and is excluded as unstaged. Git LFS pointers and submodule pointers in either the selected index or committed target cannot be inspected, so Zedbee reports every affected path as incomplete. If no check needs those paths as source code or formatted text, as with images and submodules, the remaining files are still checked. Binary assets remain allowed, but a binary file whose path is selected by an enabled source, formatting, or vulnerability check is incomplete rather than silently skipped. Intentional per-path suppressions are configured with `exclusions`.

An analyzer may inspect a whole file or project when correctness requires it. Zedbee separately attributes the result and reports only issues introduced or worsened by the selected target changes.

Committed branch scans can omit lint and TypeScript checks for an unchanged, separately locked npm workspace with missing dependencies when both snapshots prove its compiler inputs are independent of the selected changes, including ordinary JSON content edits. A workspace that consumes a changed data file still requires analysis. If independence cannot be established, Swarm retains the check and reports any missing installation with applicable remediation. The branch-scan verdict describes the selected committed changes.

Independent projects can live in subdirectories without a root `package.json`.
Zedbee discovers them from the selected snapshot; running from `web/` is not
required. Complexity and structural-security checks normally read only changed
files and their baseline counterparts. Other checks may need surrounding project
code. See [nested projects and scan scope](support.md#nested-projects-and-scan-scope).

## Configuration

The optional root configuration is `.zedbeerc.jsonc`. It is data, not executable project code.

```jsonc
{
  "$schema": "./node_modules/zedbee/schema/zedbee.schema.json",
  "schemaVersion": 2,
  "profile": "recommended",
  "checks": {
    "formatting": {
      "severity": "error",
      "settings": {
        "printWidth": 100,
        "singleAttributePerLine": true,
        "singleQuote": true,
      },
    },
    "lint": { "rules": { "no-console": "warn" } },
    "cyclomaticComplexity": { "max": 20, "blockWorsening": true },
    "readabilityComplexity": { "max": 15, "blockWorsening": true },
    "duplication": {
      "threshold": 5,
      "settings": { "minLines": 5, "minTokens": 50, "mode": "mild" },
    },
    "reactCorrectness": { "rules": { "react/prop-types": "off" } },
    "reactAccessibility": {
      "rules": { "jsx-a11y/no-autofocus": "warn" },
    },
    "vulnerabilities": { "severity": "error", "onUnavailable": "block" },
  },
  "overrides": [
    {
      "files": ["**/*.test.{ts,tsx}"],
      "checks": {
        "lint": { "rules": { "no-console": "off" } },
        "formatting": { "settings": { "printWidth": 88 } },
      },
    },
  ],
  "exclusions": [
    {
      "files": ["**/*.snap", "coverage/**"],
      "checks": ["formatting", "lint", "types"],
      "reason": "Known snapshot and generated files are intentionally excluded.",
    },
  ],
  "reporting": {
    "source": "interactive",
    "terminalFindingLimit": 25,
    "temporaryReportMaxAge": "24h",
    "agentGuidance": {
      "opening": "Use the complete report as the source of truth.",
      "nextStep": "Fix every blocking finding, then run Zedbee again.",
    },
  },
  "git": { "warnAfter": "10s", "timeout": "2m" },
  "failOnIncomplete": true,
}
```

Settings written for an earlier release (`"schemaVersion": 1`) are upgraded by `zedbee init`, which keeps your choices and comments. Until then, scans stop and say so.

Profiles are `fast`, `recommended`, and `thorough`. A check can use severity `off`, `warn`, or `error`, and timing `relevant` or `always`. Exactly seven configurable checks expose additional managed settings: `formatting`, `lint`, `cyclomaticComplexity`, `readabilityComplexity`, `duplication`, `reactCorrectness`, and `reactAccessibility`. The complete option tables, defaults, rule boundaries, and override examples are in the [check guide](checks.md).

`relevant` selects checks from their actual inputs in the selected snapshots.
Ordinary Python, documentation and `.gitignore` changes skip TypeScript and typed
lint when source/configuration metadata proves they are unrelated. Source
changes, JSON/JSONC, dependency inputs and compiler configuration still select
analysis; TypeScript includes affected unchanged consumers across workspaces, while ordinary lint executes on changed source endpoints.
Custom inherited configuration filenames, unknown inputs and incomplete metadata
retain conservative analysis. Policy edits can also select compiler work even
when they only change reporting. `always` retains supported full project
comparisons for unrelated nonempty changesets.

Under recommended defaults with managed formatting, Python edits select secrets and, when Python checks are enabled with `zedbee python install`, managed Python checks;
an ordinary `.gitignore` edit plus a Markdown deletion also selects only secrets.
A Markdown deletion alone starts no analyzer jobs, while a Markdown edit selects
formatting and secrets. `.gitignore` is text and can contain a secret. Project
formatter plugins, profiles and policy overrides can change selection; see the
[check selection details](checks.md). A skipped check has not analyzed and passed
its inputs.

Overrides are evaluated in array order for each repository-relative file. Every matching patch is applied, and a later matching override takes precedence for the fields it supplies. This is true per-file behavior: two selected target files in the same workspace can receive different formatting, rule, complexity, severity, and timing policy. Duplication is the exception because jscpd compares a workspace as a whole; its `threshold`, `minLines`, `minTokens`, and `mode` settings are workspace-wide and are rejected in file overrides.

`exclusions` suppresses named checks for exact files or directory globs. Each entry must include at least one repository-relative path, at least one check ID, and a short reason. Exclusions are applied after file overrides, so a matching exclusion always wins for the named checks. Patterns use forward slashes and support ordinary `*`, `**`, and `?` matching; absolute paths, parent traversal, negation, braces, and extended globs are rejected. Other checks still inspect the path. JSON reports include the configured exclusions and identify the ones that matched the selected changes.

An entry can instead use `"syntax": "gitignore"` with a repository-relative `basePath` (`"."` for the root). Its `files` array then contains ordered ignore-file lines, including comments, directory rules, escapes, and `!` re-inclusions. Each entry is evaluated independently; a re-inclusion cannot undo another entry's exclusion. This syntax uses Prettier's case-insensitive gitignore matching. `init --formatting copy` uses it to preserve project-root `.prettierignore` and `.gitignore` files for formatting only. Repeat copy updates generated entries and preserves handwritten exclusions; switching away from copy removes its generated exclusions. These are saved rules, not live references to the original files.

`overrides[].excludeFiles` has a different purpose: it prevents that override from applying while leaving normal checks enabled. Its patterns use the same repository-relative glob syntax as `overrides[].files`.

Run `zedbee checks` to inspect effective settings, their profile or repository source, and configured file overrides without running analysis. It reads the staged settings, and says on standard error when the saved file has changes that are not staged, or when a file pattern in `overrides` or `exclusions` matches no staged file. Use `zedbee checks --format json` for the complete machine-readable view. `zedbee init` deliberately writes only the selected profile/checks and existing guidance; the shipped editor schema, this documentation, and `zedbee checks` are the settings discovery surface.

`reporting.source` accepts `never`, `interactive`, or `always` and defaults to `interactive`. `never` omits ordinary source from every format, `interactive` includes it only in Ink, and `always` includes it in Ink, text, JSON, and SARIF. An explicit `--source include` or `--source omit` overrides repository policy for that scan.

The configuration example is illustrative. `zedbee init` writes editable recommended guidance. `opening` and `nextStep` can be blanked independently with `""` to hide only that message. The fixed complete-report lines remain when a configured message is blank.

`reporting.terminalFindingLimit` defaults to 25 findings for automatic terminal output and forced `--format ink`; set it to a positive integer or `"all"`. The limit applies to findings only, with blockers first. Counts, disclosures, incomplete checks, report warnings, guidance, and report paths are never limited. Automatic scans always save a complete versioned JSON report, including passes with zero findings. `reporting.temporaryReportMaxAge` defaults to `"24h"`. Temporary reports become eligible for cleanup at the configured age. Later scans clean the current checkout and may also clean reports registered by newer versions from other checkouts. Cross-checkout cleanup is bounded and best effort; older reports with unknown retention are cleaned only when their own checkout runs maintenance. The operating system may remove them sooner. These handoffs are not archives.

The versioned editor schema ships with the installed package at `schema/zedbee.schema.json`. `zedbee init` writes a relative reference to the local installation, including installations in subfolders, so validation does not depend on a website being available.

When interactive setup needs a local Zedbee installation, it first shows a project-folder selector. Arrow keys select a folder; Enter prepares that project by adding Zedbee as a development dependency, then continues into setup and review automatically. Detected Prettier projects are labeled in the list. Failures remain in the selector for retry. Escape cancels; canceling preparation already in progress may leave package-manager changes. Non-interactive setup reports the available install locations without installing automatically.

Setup formats `.zedbeerc.jsonc` before showing the review. When root project formatting is selected, setup gives this generated configuration a managed formatting override so its first commit uses the formatter that wrote it; project source retains native formatting. After applying setup, stage the configuration and the other generated files before running `zedbee checks` or committing: those commands read the staged snapshot. A scan with `--base` reads configuration from the selected commits, so staging a new configuration does not change an earlier committed scan.

When Prettier projects are detected only in subfolders, setup defaults formatting to those folders. The interactive formatting-scope control can instead select the whole repository, including docs and other folders. `--formatting-scope projects|repository` makes the same choice in non-interactive setup. Other checks keep their configured scope.

## Agent workflow

`zedbee agent show` prints the packaged scan, repair, and verification skill as Markdown without scanning, editing files, or requiring a Git repository. Give that output to any coding agent, or install it for automatic skill discovery:

```sh
# Preview the destination without writing
zedbee agent install codex
zedbee agent install claude

# Install the selected repository skill
zedbee agent install codex --yes
zedbee agent install claude --yes
```

Codex uses `.agents/skills/zedbee/SKILL.md`; Claude Code uses `.claude/skills/zedbee/SKILL.md`. Installation resolves the Git repository root even when invoked from a subfolder, refuses symlink destinations, and leaves the Git index unchanged. An identical existing skill succeeds without writing; a different existing file is preserved with status 1. Review any customized or older skill before replacing it. Status 0 means instructions printed, installation previewed, or the requested skill is installed; status 2 means setup failed. Installation never runs repairs.

Invoke `$zedbee` in Codex or `/zedbee` in Claude Code with the development task. If a running agent has not discovered the newly installed skill, start a new session or give it `zedbee agent show` output. Repository skill locations follow the [Codex skill documentation](https://developers.openai.com/codex/skills/) and [Claude Code skill documentation](https://code.claude.com/docs/en/skills).

The [packaged workflow](../plugins/swarm/references/scan.md) is the maintained source. It directs the agent to inspect existing work, select the intended staged or committed comparison, read every finding and incomplete check, explain findings, make only authorized repairs, run relevant tests, and rescan the updated proposal. It adds no AI service or credentials. Model decisions and edits belong to the invoking agent and remain subject to its normal permissions and repository instructions.

Normal `scan` reads the index; `scan --base` reads committed HEAD. A working-tree repair alone does not change either target. The workflow requires the agent to preserve partial staging, update only authorized target content, and disclose any outstanding verification when staging or committing is outside its authorization. Whole-file formatting and partial fix failures require particular care. Existing scan/fix contracts and telemetry preferences are unchanged.

## Managed analyzer boundary

Zedbee bundles its own Prettier installation so installing Zedbee preserves the project’s Prettier version and command. Zedbee ships and pins Prettier 3.9.6, ESLint 9.39.5, typescript-eslint 8.74.0, TypeScript 6.0.3, Secretlint 13.0.6, eslint-plugin-react 7.37.5, eslint-plugin-react-hooks 7.1.1, eslint-plugin-jsx-a11y 6.10.2, ast-grep 0.45.1, jscpd 5.4.2, Dependency Cruiser 18.7.2, and Knip 6.32.2. The default managed engines use inert analyzer configuration and do not load project ESLint, Secretlint, Babel, parser, plugin, or executable analyzer configuration. Project Prettier and experimental project ESLint run only with explicit trust, as described in the [formatting guide](checks.md#formatting-engines) and [project ESLint guide](checks.md#experimental-project-eslint). Managed rule options follow the analyzer and plugin versions pinned by the installed Zedbee release; only bundled managed rules can be configured. TypeScript configuration is parsed as selected snapshot data, not executed; installed declaration packages may be resolved through the constrained project `node_modules` boundary. Workspace manifests and pnpm workspace declarations have a 16 MiB (16,777,216 byte) file limit for repository inspection. Reduce generated metadata that exceeds this limit before retrying. Typed lint reads every contained `tsconfig*.json` in an inspected workspace and checks each file with the first project that covers it. When only changed files are checked, it stops loading projects once all of them are covered. By default, a TypeScript file outside every loaded project makes typed lint incomplete. This avoids validating changed target code under unrelated compiler settings. Typed-lint failures include safe file paths, loaded TypeScript project paths, and the baseline or target snapshot identity in their diagnostics; engine failures remain distinct from project-coverage failures.

The default managed engines do not load native analyzer configuration, including native Prettier and ESLint configs. The explicitly trusted [project formatting engine](checks.md#formatting-engines) and [project ESLint engine](checks.md#experimental-project-eslint) are exceptions; other analyzers keep the managed boundary. Teams using managed engines may see different results from their native configurations. Re-express the supported policy in `.zedbeerc.jsonc`, within Zedbee's bounded managed settings, rather than expecting native configuration parity. Generated package-manager lockfiles are excluded from formatting scans and fixes, but remain eligible for other supported checks; see [formatting settings](checks.md#prettier-settings).

For commands used in package scripts, Knip reads the installed dependency's
`package.json` command names as data. This lets it connect commands such as
`project-check` to the dependency that provides them, including workspace-local
and root installations. It does not execute those commands, install packages,
or load their code or plugins. Missing installed metadata can limit command
recognition. Changes to this metadata invalidate saved dead-code results.

Zedbee treats its own entry in `dependencies` or `devDependencies` as intentional
use, including in workspace packages. You can run it directly from the terminal;
no hook, package-script alias, or source import is required. This exception applies
only to unused-dependency findings for the package named `zedbee`. Other unused
dependencies, undeclared imports, vulnerabilities, and other checks are unchanged.

Workspace-wide project checks inspect a workspace as a whole, then compare the isolated selected baseline and target snapshots so existing debt remains non-blocking. This roughly doubles analyzer work. Zedbee runs Knip in a fresh internal worker for each snapshot side, using a captured filesystem shared by Knip and its pinned Oxc WebAssembly resolver. Framework plugins and executable project configs remain disabled. Dynamic imports, framework conventions, wildcard package exports, and TypeScript path aliases may need future managed profiles. Package import aliases (`#name`) in the selected `package.json` are supported, including exact mappings, wildcard mappings, conditions, and fallback arrays. They use the nearest package manifest and the same scan boundary as other imports: an alias cannot bypass checks against installed packages outside the snapshot inventory. Missing aliases remain normal Knip findings; unsafe targets make the dead-code check incomplete. Knip findings can be cached when complete input metadata is available, including the absence checks that protect package resolution. jscpd runs as a subprocess and receives an exact source-file list. Zedbee runs it on the baseline only when the target is over the duplication threshold. Dependency Cruiser runs through its public API.

React correctness runs for React, React DOM, Ink, Next.js, and Remix. DOM accessibility runs only when inspection finds React DOM, Next.js, or Remix, so Ink terminal components do not receive browser-DOM advice. For each baseline and target workspace, React correctness calibrates version-sensitive rules from that snapshot's direct manifest declaration and, when available, an unambiguous matching record in a supported lockfile. It falls back silently to the manifest and then Zedbee's managed React 19.2 baseline; developers do not need to edit lockfiles for Zedbee. The managed plugins never use `detect` mode or load project `node_modules`. See the [React analysis policy](react-analysis.md).

Zedbee Readability Complexity is an original metric, not Sonar Cognitive Complexity, and teams migrating from Sonar must recalibrate thresholds. The built-in structural-security rules are deliberately narrower than Semgrep: they have no dataflow, taint, interfile analysis, reachability, framework packs, or live rule registry. See [the readability scoring contract](readability-complexity.md), [React analysis policy](react-analysis.md), and [structural-security coverage](structural-security-coverage.md).

Use another repository-contained JSONC file when needed. Selected-index and committed scans reject external configuration paths rather than reading live filesystem configuration:

```bash
npx zedbee scan --config config/zedbee.jsonc
```

## Output

```text
--format auto   Branded Ink in a wide interactive terminal; linear ANSI-free text otherwise
--format ink    Live Ink progress and the compact Zedbee result
--format text   Stable human-readable output
--format json   Versioned structured output for CI and agents
--format sarif  SARIF 2.1.0 structured output for enterprise ingestion
```

The live Ink display starts with a preparation status before checks are queued. It shows the active scan stage, including snapshot construction, project inspection, analyzer input preparation, and cleanup, with elapsed time for that stage. Preparation stages do not count as checks or findings.

Accessibility controls:

```bash
npx zedbee scan --no-color
npx zedbee scan --no-animations
NO_COLOR=1 npx zedbee scan
```

Status always includes labels or symbols in addition to color. Animated Ink scans remain visible for at least 400ms so the transition can be perceived; `--no-animations` bypasses that minimum instead of adding a delay. A configurable display delay is deferred beyond v1. Text and JSON output contain no terminal animation, delay, or logo control sequences.

Source excerpt controls:

```bash
npx zedbee scan --source include
npx zedbee scan --source omit
```

Ordinary selected target source may be visible in interactive Ink by default to the human or agent that invoked Zedbee. Text, JSON, and SARIF source is opt-in with `--source include` unless repository policy is `always`. Excerpts come only from the exact selected target—the Git index in index mode or committed `HEAD` in base mode; secret findings are always redacted regardless of policy or CLI override.

Redirect complete stable reports with normal shell redirection:

```bash
npx zedbee scan --format text > zedbee-report.txt
npx zedbee scan --format json > zedbee-report.json
npx zedbee scan --format sarif > zedbee.sarif
npx zedbee scan --format text --source include > zedbee-report-with-source.txt
```

Automatic scans use branded Ink in a wide ordinary TTY. Narrow terminals, redirected output, CI, `TERM=dumb`, and screen-reader output use a linear ANSI-free result. Every automatic scan writes a complete versioned temporary JSON report, even on pass with zero findings. Its path appears once on its own logical line after the result and only after the file exists. In branded output, the closing `AGENT NEXT STEP` guidance and `COMPLETE REPORT` heading appear in a `NEXT STEPS` panel; the path follows outside the frame. Long paths may visually wrap without inserted line breaks. Configured guidance is preserved for every outcome, including a pass. Fixing only the visible preview is insufficient—process every finding in the complete report.

Automatic output and explicit `--format ink` show at most `reporting.terminalFindingLimit` findings; blockers appear first. Explicit Ink writes a temporary report only when its finding preview overflows. If an automatic or overflowed Ink report cannot be retained safely, Zedbee shows every finding, omits report paths and configured guidance, preserves the canonical scan outcome, and prints the fixed `REPORT UNAVAILABLE` alert at both the top and bottom. The closing alert occupies `NEXT STEPS` in the branded automatic dashboard. A dashboard without closing callouts omits that panel. Any `REPORT DELIVERY WARNING` is a detail panel, not that fixed alert.

Long text-mode scans print an update to stderr every 30 seconds. The update shows the scan phase or active checks, with the current parent number during a staged merge. The final report goes to stdout.

Explicit `--format text`, `--format json`, and `--format sarif` output remains complete, has no finding cap, and writes no sidecar. Redirect an explicit format when you need a durable saved location. SARIF is the complete, deterministically ordered enterprise export and retains Zedbee's normal exit status. See the [reporting guide](reporting.md) for the full contract, including incomplete-scan notifications, retention, and source-excerpt behavior.

Every command that supports `--format json` prints one document that opens with the same three fields, followed by that command's own:

```json
{ "schemaVersion": 2, "command": "scan", "exitCode": 0 }
```

`exitCode` always matches the process exit status.

For coding tools and CI, prefer `zedbee scan --format json` or `zedbee scan --format sarif` when the receiving system ingests SARIF. Both are versioned, deterministically ordered, ANSI-free, repository-relative, and include stable finding IDs, attribution evidence, incomplete states, and network disclosures. When automatic output provides a complete report path, coding tools must process that file rather than only the preview. They must respect exit code 2 as unknown/incomplete—not as a clean scan—and should never bypass the hook merely because a finding is not automatically fixable.

## Exit codes

| Code | Scan meaning                                            | Managed-fix meaning                                                                                    |
| ---: | ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
|  `0` | Scan completed with no blocking findings                | Preview/cancel made no writes, or every approved file operation completed without an issue             |
|  `1` | Scan completed and repository policy blocked the commit | Partial completion: safe files may be applied while skipped fixes and their reasons are reported       |
|  `2` | Zedbee or an enabled check could not complete           | The current staged code could not produce a trustworthy complete fix plan, so the plan was not applied |

Interrupted scans wait for execution cleanup before removing temporary snapshots and returning the platform's conventional interruption status. Unproved cleanup retains snapshots and reports the cleanup failure.

## Hooks

Interactive setup first asks whether to install Git hooks. Where supported, the
next two choices control whether to keep the hook scripts in version control
and whether to include the Husky helpers that run them in fresh worktrees.
A new tracked setup adds hook files and an installer under
`.husky/`, plus a `prepare` step in `package.json`. Existing `prepare` commands
are preserved. Review and commit those changes; normal dependency installation
then activates both hooks for teammates. Installation with scripts disabled does
not activate hooks; run `npx --no-install zedbee hooks install` afterward if needed.
If Swarm is installed only in a subfolder, teammates must run the `hooks install`
command that setup prints, because `prepare` runs in the repository root.
The installer skips CI, `HUSKY=0`, and directories without Git metadata; the
tracked prepare script also skips when Zedbee is absent in a production-only
install, or when only `package.json` was copied, as in many container builds.
If setup added `node .husky/install.mjs` in an earlier release, that step fails
in such a build; copy `.husky` too, or take the new step from a fresh setup. Setup itself does not download dependencies or run project scripts.

### New worktrees

A new Git worktree works without any setup. The first commit there, or the first `zedbee scan` or `zedbee fix`, installs the worktree's packages and then carries on. Later commands start straight away.

Swarm installs only folders whose lockfile is tracked and that another checkout of the same repository has already installed. It uses your package manager's exact-lockfile install (`npm ci`, or the pnpm, Yarn or Bun equivalent), including the project's own install scripts. Commands started together share one install, and an interrupted install is finished by the next command. It never runs in the main checkout or in CI. Set `ZEDBEE_WORKTREE_INSTALL=off` to turn it off.

`npx zedbee` needs an installed copy to start. In a worktree with no packages yet, start the main checkout's copy, which installs them. Replace `.` with the folder that holds `node_modules`, such as `web`:

```bash
node "$(git rev-parse --git-common-dir)/../node_modules/zedbee/dist/checkout/start.mjs" . scan
```

#### With Husky

Husky keeps the scripts that Git runs in an ignored folder, `.husky/_`. Without them, a new worktree commits without running Swarm. `zedbee init` therefore proposes tracking the stock Husky scripts whenever it can. Review them, run the staging commands that setup prints, and commit them with the hook bodies and `.husky/.gitattributes`. Worktrees made from that commit then scan from their first commit.

Git keeps one hooks setting for every checkout of a repository. After tracked setup, a checkout without the new `.husky` files runs no hooks, so setup names each one. If another checkout already runs a local hook, interactive setup starts on the local choice instead, and installing dependencies leaves the setting alone until every checkout has the files.

The staging commands use `--force` because Husky ignores that folder, and record executable mode even when `core.filemode` is false. The attributes keep shell scripts at LF line endings. Keep the existing `prepare` script.

If your project customizes those scripts, uses another hook path, or chose `zedbee init --hook husky`, run your usual Husky setup in each checkout. `zedbee doctor` warns when a new worktree could miss the scan.

### Setup options

New tracked setup requires a root `package.json` and refuses to replace custom
local hooks whose execution cannot be preserved. Interactive setup keeps Local
and No available when tracked setup is unavailable. Automatic edits of non-shell
Git hook scripts are refused; integrate Zedbee through their existing tooling.
Interactive `--hook auto` recommends tracked setup when the stock local runtime can safely be tracked, including in a single checkout. You can instead keep the hook scripts in version control without sharing the dispatcher runtime: setup activates this checkout, and each fresh checkout needs its normal hook setup. Choosing not to keep the hooks in version control retains the detected integration. Explicit `--hook husky` keeps ordinary Husky selected. Noninteractive `--hook auto --yes` retains the detected integration or uses a
local hook. Use `--hook tracked --yes` to explicitly request tracked setup.

Local hooks stay in Git's private checkout files. They are not shared by a
commit, push, or clone, so each teammate must opt in separately. Either kind
can be bypassed by Git options; neither makes checks mandatory on a server.

`zedbee init --hook auto` detects Husky, Lefthook, simple-git-hooks, or raw Git hooks. It preserves unrelated commands, shows exact before/after hashes and diffs, refuses symlink targets, writes atomically, and rolls back earlier writes if a later write fails. Both hooks use the same detected integration. Linked worktrees resolve the real Git hook paths instead of assuming `.git` is a directory. Setup edits Lefthook files written in YAML; for TOML or JSON it shows the commands to add. It does the same when simple-git-hooks has a configuration file of its own, because the tool then ignores `package.json`. Activation is reported as pending when either required manager dispatcher is missing, disabled, or stale.

Setup locates an installed Zedbee declared by a project `package.json`, preferring the repository root when multiple installations exist. Generated hooks invoke that package's CLI directly through Node, for example `node './web/node_modules/zedbee/dist/cli.js' scan --hook-invocation`, inside a subshell at the Git root. This also handles existing hooks that change directory and Lefthook commands with a custom `root`, without changing the working directory of surrounding commands. The Zedbee invocation stays at the Git repository root, so an installation in `web/` does not require a root `package.json` or moving `.zedbeerc.jsonc`. This works with local hooks and existing hook integrations; creating a new tracked setup still requires a root manifest as described above.

If no declared, usable installation exists, interactive setup offers the folder selector above. Non-interactive setup explains where to install Zedbee and writes no hook. `--hook none` remains available to configure checks only. Generated hooks never download packages. The pre-commit command uses `scan --hook-invocation`; the pre-merge-commit command adds `--merge`. When Git identifies an automatic merge during `git pull`, the generated hook prints a skip message and returns before starting analysis. Other hook commands still run. Completing a conflicted pull or a `--no-commit` pull with `git commit` still scans your staged result. A direct `git merge`, an explicit manual scan, and explicit JSON or SARIF scans retain merge analysis. Each merge comparison checks the staged result against one parent. The live dashboard labels the current parent and updates its comparison tally as checks finish. The final merge report counts findings introduced relative to every parent. Fast-forward merges create no merge commit and do not invoke either hook. An existing pre-merge-commit hook that delegates to the configured pre-commit hook keeps that delegation and follows the same pull behavior. Generated shell invocations stop immediately if the scan blocks or cannot complete, so a later command or `exit 0` cannot hide the failure. Re-running setup refreshes generated commands without duplicating them and preserves custom hook commands. Existing lint, type, and secret commands are preserved too; disable overlapping Zedbee checks if those checks are already covered by your hook.

A pre-commit scan compares HEAD with the index. A no-change `git commit --amend` therefore has no staged changes to scan and does not check the content already in the commit. When an amend includes new staged edits, the hook checks those edits relative to the old HEAD; it does not recheck the entire amended commit. After amending a commit with a parent, run `node ./node_modules/zedbee/dist/cli.js scan --base HEAD~1` to compare the amended HEAD with its parent. This command cannot select a parentless root commit with `HEAD~1`. Base mode inspects committed snapshots, not unstaged working-tree edits.

For a rewritten stack, choose the commit or ref immediately before the stack (for example, `origin/main` if it is the pre-stack base) and run `node ./node_modules/zedbee/dist/cli.js scan --base origin/main` after the rebase. This compares the final HEAD against the merge base with that ref across the whole selected range; `HEAD~1` selects only the last commit. Ensure the chosen ref and history are available locally.

Ordinary `git rebase` and `git cherry-pick` operations do not run Zedbee's pre-commit or pre-merge-commit hooks. Use a committed branch scan after either operation, or require a CI check before merging. A later explicit `git commit`, including during a rebase or after a `git cherry-pick --no-commit`, still invokes the pre-commit hook. During a rebase, a clean automatic hook scan uses one short line; findings and other important notices retain the full report.

## Rebases and stash-free formatting

Hooks do not run for commits replayed by `git rebase`. For a linear stack with a clean worktree and installed dependencies, run:

```bash
git rebase --reschedule-failed-exec --exec 'node ./node_modules/zedbee/dist/cli.js scan --base HEAD^' origin/main
```

The command runs after each replayed commit. Base mode compares committed HEAD with the merge base of the supplied ref and HEAD, so `HEAD^` selects the current commit against its first parent. The scan does not modify HEAD or the index. The recipe assumes each replayed commit has a parent and does not validate merge commits against every parent. A failure or incomplete scan stops the rebase; review the report, correct and amend the current commit, and run `git rebase --continue`; `--reschedule-failed-exec` reruns the failed scan after the amendment. If installed under `web/`, use `node ./web/node_modules/zedbee/dist/cli.js` in the exec command. An aggregate `node ./node_modules/zedbee/dist/cli.js scan --base origin/main` checks the final branch against its merge base. Ensure the upstream ref and history are available locally. Exit codes 1 and 2 mean blocked and incomplete, respectively.

Zedbee does not use the Git stash for its own scans. Existing hook commands are owned by the project and remain in place across `zedbee init` upgrades. In particular, a separate lint-staged command may use the shared stash even when the Zedbee command does not. For concurrent worktrees, replace that formatting step with a project-owned staged-content verifier that reads the index, checks formatting without writing the working tree or index, and exits nonzero on failure. Format and stage changes separately, taking care to preserve partially staged files; disabling lint-staged's stash while allowing its tasks to modify files does not provide that guarantee. Test the replacement with partial staging, existing stash entries, failures, and simultaneous worktrees before adopting it.

## Cache and performance

Use `zedbee scan --no-cache` for a diagnostic run without observation-cache reads or writes. It preserves analysis and input validation; service reuse remains separately controlled by `--no-service`. The default cache policy is unchanged.

Saved JSON reports include bounded local scan timing metadata when available. See [local timing diagnostics](reporting.md#local-scan-timing-diagnostics) for the distinction between elapsed, queue and worker time.

Zedbee may cache content-addressed, normalized observations for audited local analyzers. Cache keys include source mode, the exact baseline and target identity, snapshot inventories, policy, workspace/config inputs, installed engine package identities, and runtime platform. TypeScript and lint capture their dependency files and resolution state; Knip captures its permitted snapshot inputs and package-absence guards. These inputs are checked again before saved findings are reused. Incomplete metadata prevents saving or reusing a result, and unknown checks default to uncached. Missing engine package metadata, cache failures, and corruption are misses and never reduce coverage. Source, raw analyzer output, Secretlint observations, OSV results, secrets, and online response bodies are never stored in the observation cache. Cached and uncached reports are required to remain semantically identical.

Scan time depends on project size, enabled checks, baseline comparison, and validated cache reuse. A running service does not mean every analyzer remains loaded: some engines retire after a session or snapshot side. These lifecycle choices do not guarantee faster scans. See [safe analyzer diagnostics](reporting.md#safe-analyzer-diagnostics) to investigate a slow or incomplete job.

Check selection precedes analyzer startup and source capture. An eligible scan
with no jobs opens no analyzer session; a secrets-only scan captures changed files
and their baseline or rename counterparts. Git selection, configuration checks,
snapshot safety checks and project inspection still take time. Reported elapsed
check durations can include worker waiting and are not measurements of analyzer
CPU time.

## Current coverage

The managed suite currently includes:

1. Prettier formatting, ESLint and typescript-eslint lint, TypeScript diagnostics, both complexity metrics, original ast-grep security checks, React correctness, and React DOM accessibility.
2. jscpd duplication, Dependency Cruiser architecture validation, and Knip dead-code/package-hygiene analysis across npm, pnpm, Yarn, and Bun workspaces.
3. Exact index or committed snapshots, baseline comparison, changed-range and syntax-entity attribution, stable text/JSON output, and the live Ink progress display.
4. Direct Secretlint scanning with irreversible redaction, plus the bounded Zedbee OSV API client for disclosed online vulnerability comparison.

Optional Semgrep is not part of the v1 managed suite and is not silently approximated by the current structural rules. Online vulnerability scanning sends package names, exact versions, and the npm ecosystem identifier to `api.osv.dev`; source code and file hashes are not sent. There is no offline database mode. Choose whether an OSV outage blocks or warns with `checks.vulnerabilities.onUnavailable` or guided `zedbee init`.

See [the complete check matrix](checks.md), [support matrix](support.md), [privacy and data handling](privacy.md), and [security policy](../SECURITY.md).

## Troubleshooting

- Run `npx zedbee doctor` first; JSON mode is useful when sharing sanitized diagnostics.
- Exit code 2 means a required result is incomplete. Resolve the diagnostic rather than treating it as a pass.
- For a snapshot cleanup failure, resolve the reported execution/cleanup problem before removing retained snapshots. Inspect the exact listed Zedbee temporary directory when one is safely validated. If no path is listed, inspect the OS temporary directory for stale `zedbee-snapshot-*` directories. Correct temporary-directory permissions, locks, or filesystem problems before retrying; persistent problems can leave additional snapshots on later scans.
- Typed lint executes on changed source endpoints for ordinary source edits while reading each snapshot's contained TypeScript projects for context. Configuration changes, merge comparisons and `when: "always"` can widen execution; the report states the reason. In the target snapshot, every TypeScript file selected for typed lint must belong to at least one loaded project. A file only the baseline missed does not block, but problems it already had can be reported as new.
- For files intentionally outside every TypeScript project, a file override can set `checks.lint.typeInformation` to `"when-available"`. Zedbee then runs basic TypeScript lint without rules that require type information. The default is `"required"`; Zedbee never reduces coverage silently.
- Intent-to-add entries are excluded from index mode as unstaged. Git LFS pointers, submodule pointers, and binary inputs selected by enabled text/source checks remain incomplete in either source mode with every affected path reported; use `exclusions` to intentionally suppress paths for specific checks.
- OSV connectivity failures follow `checks.vulnerabilities.onUnavailable`: `block` fails closed, while `warn` reports the incomplete check and permits the commit if nothing else blocks.
- If a hook cannot find Zedbee, restore this checkout's dependencies using the repository's package-manager instructions. New worktrees [install their own packages](#new-worktrees) first; the hook explains if it cannot. Hooks never download a different Zedbee version. Missing dependencies required by a running check are reported separately as incomplete analysis.
- Upgrading the installed package alone does not rewrite existing hooks. The next scan detects recognized outdated generated commands and displays **HOOK UPDATE NEEDED** after the scan result, inside the branded frame when using Ink. Plain-text output carries the same notice, JSON has separate `hookUpdate` metadata, and `zedbee doctor` reports a hook-state warning. This setup advice does not add findings or change the scan outcome, and repeats until the commands are refreshed. Run `zedbee init` to preview and apply the generated hook refresh. Custom hook commands are preserved and need a manual update. Lefthook and simple-git-hooks still require their normal activation step when setup reports activation as pending. Inspection is local and read-only; it never runs project hooks or downloads an update. The reminder appears when Swarm next runs, rather than in the package manager's installation output.
- When a linked worktree uses the main checkout's Husky dispatcher, its local hook bodies are not used. `init`, `scan`, and `doctor` inspect the shared hooks; run `zedbee init` in the main checkout if they need a refresh. Equivalent beta.23 guarded hooks remain valid. Their original guard reports a missing CLI before the updated CLI can start.
- pnpm and modern Yarn lockfiles that use YAML alias references (including anchor-based reuse) make vulnerability analysis incomplete. Zedbee deliberately disables alias expansion to keep lockfile parsing bounded. Regenerate the lockfile with the package manager rather than hand-authoring reusable YAML nodes.
- If a repository commits a package beneath `node_modules` and source code imports it, managed Knip analysis is incomplete. Zedbee refuses to let snapshot-controlled packages participate in analyzer module resolution; remove the committed package and restore dependencies through the package manager and lockfile.
- Framework-heavy Knip projects may need future managed profiles. These cases are reported rather than silently skipped.

### Selected changes and check coverage

Scan output distinguishes completed, skipped and incomplete check executions. In a repository with healthy project discovery, changed JavaScript outside every project is listed as skipped by project-dependent checks; independent checks still run. Lost project owners, missing projects and strict coverage requirements remain incomplete. Multiple workspace targets can contribute separate executions. Disabled checks are not counted as skipped. When every reported check is skipped, an allowed result says no applicable checks ran; when the execution list is empty, it says no checks ran for the selected changes. Neither claims that code was validated.

Optional JSON `changeSummary` contains `added`, `modified`, `deleted` and `renamed` path counts from the selected index or commit comparison. Renames count once. The field is absent when change discovery failed and for combined merge comparisons. Existing `summary.passed` still counts completed executions without findings.

A scan does not know whether an earlier staging command failed. Chain staging and committing with `&&` and review the selected changes; see [staging troubleshooting](support.md#staging-and-deletion-only-commits).

Experimental ESLint setup options for `zedbee init`:

- `--lint managed|project`: select bundled rules or the project's installed ESLint.
- `--trust eslint`: explicitly grant execution trust when applying project setup.
- `--trust eslint-messages`: separately allow source-bearing diagnostic text in local reports.

Review the experimental support boundary in [Checks](checks.md#experimental-project-eslint)
before choosing project mode. `zedbee doctor` inspects installation, flat config,
and stored trust as data, without executing the configuration.

### Managed diagnostic messages

`zedbee scan --messages contextual` preserves reviewed module, member and function descriptions in local output. This is the default. `--messages source-free` requests trusted source-free explanations. Combine it with `--source omit` for a report without diagnostic names or source excerpts. The repository setting is `reporting.messages`; the CLI choice overrides it.

Contextual output is local reporting, including temporary JSON reports, and can contain source-derived names. Sensitive or unsupported details are withheld with redaction metadata. Telemetry, ordinary progress events and persistent observation-cache prose remain source-free. Native project ESLint full messages still require their separate local permission.

The managed source-free option does not override separately authorized full project ESLint messages. When sharing a report from project ESLint mode, also set `reporting.projectEslintMessages` to `"redacted"`.

## `zedbee python install`

Enable Python checks for this clone and all its worktrees. This command downloads and verifies the matching runtime from the Zedbee release. Subsequent scans and hooks work offline.
