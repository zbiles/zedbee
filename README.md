# Zedbee

![Zedbee Swarm app screenshot](https://www.zedbee.dev/images/zedbee-swarm.png)

A trust gate for AI-assisted development.

AI coding tools can write code faster than a team can review it. Zedbee checks JavaScript and TypeScript changes before they become commits, or in CI before a merge. It looks for security issues, exposed secrets, code quality problems, and more. Your team decides which findings block the work.

Zedbee reports problems your changes introduce or make worse. Existing issues don't overwhelm every review, and developers don't have to fix the whole repository just to ship one change.

Use it alongside code review and tests. Zedbee checks human-written and AI-generated code the same way. A passing scan is not a guarantee that code is safe.

## Try it on your next commit

Requires Git and Node.js versions matching `^22.17.0 || >=24.2.0`. Run these commands from your project's root:

```bash
npm install --save-dev zedbee@next
npx zedbee init
```

Usage metadata, grouped issue types and AI tool detection are collected by default,
including in CI. Source code, paths and finding messages are excluded.
Set `ZEDBEE_TELEMETRY_DISABLED=1` before first use,
or run `npx zedbee telemetry disable` to save an opt-out. See the
[telemetry details](docs/privacy.md#usage-telemetry).

The public beta is available under npm's `next` tag. Setup recommends checks for your project and previews a `.zedbeerc.jsonc` configuration file plus pre-commit and pre-merge-commit hooks. It explains network use and asks before writing anything.

Stage the configuration and the files you intend to commit, including the package manifest and lockfile changes from installation. Then run:

```bash
npx zedbee scan
```

Zedbee scans the version you staged, even if you have edited the file again since staging it. Outside a merge, nothing staged means nothing to scan. During a merge, it compares the staged result against every parent and reports only findings new to all of them. A newly created configuration must also be staged before a scan uses it.

To check your work before staging it, run `npx zedbee scan --working-tree`. It covers staged, unstaged and untracked files, skips ignored ones, and leaves your Git staging as it was. Commits are still checked against exactly what you staged.

With the hooks installed, Zedbee scans your commits, including staged conflict resolutions. An automatic merge commit created by `git pull` skips the Swarm scan. A direct `git merge` checks the merged result against each parent. A fast-forward creates no merge commit. You can also run it manually at any time. Hooks are local and can be bypassed, so use CI with a required check if your team needs to enforce the gate before merging.

If a fresh worktree is missing Husky's ignored dispatcher, Git can accept commits
without running Swarm. Run the project's Husky setup in each checkout, or review
and commit the stock dispatchers listed by tracked setup where supported. See the
[Husky worktree setup](docs/cli-reference.md#fresh-worktrees-with-husky).

## What it checks

- Exposed secrets, known dependency vulnerabilities, and unsafe code patterns.
- TypeScript errors, lint, and formatting.
- Complex code, duplicated code, unused code and packages, and dependency structure.
- React correctness and React DOM accessibility.

Zedbee brings established tools together, including TypeScript, ESLint, Prettier, Secretlint, and Knip. You don't need to wire each one into a hook. Some checks inspect the whole project to understand a change, but Zedbee reports findings tied to the changes under review.

Enable Python checks for the current checkout with the installed Zedbee CLI:

```sh
npx zedbee python install
```

This downloads a pinned Ruff executable and Python parser from the matching Zedbee release. Later scans work offline and do not require a Python interpreter. macOS, GNU/Linux and Windows on x64 and ARM64 are supported. See [Python coverage and installation](docs/checks.md#optional-python-support).

Zedbee ships private copies of Prettier, TypeScript, typescript-eslint, React, and Zod. Its UI and Knip use those private runtimes, so installing Zedbee preserves your application's versions of these packages.

Run `npx zedbee checks` to see which checks apply to your project and what they can and cannot detect. The [check guide](docs/checks.md) lists every check, its engine, and its limits.

## Set your team's rules

Choose the `fast`, `recommended`, or `thorough` profile during setup. Use `.zedbeerc.jsonc` to set checks to block, warn, or stay off, and to adjust supported rules and thresholds. Commit that file so the team shares the policy.

You can give particular files different settings or exclude files and directories from named checks. Every exclusion needs a reason. See the [configuration reference](docs/cli-reference.md#configuration) for examples.

By default Zedbee uses its own settings: it does not load your existing ESLint, Prettier, or other native analyzer configuration, so results may differ from those tools. Formatting is the one explicit exception — after a separately confirmed trust decision, project mode runs your project's installed Prettier, its native configuration, and its plugins. Review the [supported customization options](docs/checks.md#managed-customization) and [formatting engines](docs/checks.md#formatting-engines) when adopting it.

Scans never change source files. The separate `zedbee fix` command rescans current staged code and previews supported fixes before asking for approval. It writes working files and never stages or commits. Formatting can affect an entire file, including unstaged edits. Read the [fix guide](docs/managed-fixes.md) before using it.

## Check a branch in CI

An ordinary scan checks staged changes, not the commits in a pull request. To compare your branch with `main`, install the project's dependencies and run:

```bash
git fetch --no-tags origin main
node ./node_modules/zedbee/dist/cli.js scan --base origin/main --format sarif > zedbee.sarif
```

Run the installed CLI from the repository root. If Zedbee is installed in a subfolder such as `web/`, use `node ./web/node_modules/zedbee/dist/cli.js` instead, and install that folder's dependencies first. Project Prettier mode also requires `--trust-project-prettier` in CI.

To create a GitHub PR workflow, select **Add GitHub pull-request workflow** during `zedbee init`, or run `zedbee init --workflow github --yes`. Setup previews the file, preserves an existing workflow, and uses the maintained Zedbee Action. See [workflow setup](docs/cli-reference.md#github-pull-request-workflow-setup).

The checkout needs enough Git history to find where the branches split. On GitHub Actions, set `actions/checkout` to `fetch-depth: 0`. This mode checks committed code and reads configuration from the checked-out commit.

The commit hooks do not cover ordinary `git rebase` or `git cherry-pick` operations. `scan --base origin/main` validates the aggregate changes from the unique merge base to committed HEAD; it does not inspect staged or unstaged edits. To check each replayed commit in a linear stack, first ensure the worktree is clean and the installed CLI is available, then run:

```bash
git rebase --reschedule-failed-exec --exec 'node ./node_modules/zedbee/dist/cli.js scan --base HEAD^' origin/main
```

Each scan compares that commit with its parent and leaves HEAD and the index unchanged. A blocking or incomplete scan stops the rebase; inspect the report, fix the commit (for example with `git commit --amend`), and use `git rebase --continue`; `--reschedule-failed-exec` runs the scan again after the amendment. This recipe is for linear stacks with a parent for each replayed commit; use a required CI check and an aggregate scan as well. See the [rebase and hook guide](docs/cli-reference.md#rebases-and-stash-free-formatting).

A scan returns `0` for no blocking findings, `1` for findings that block under your policy, or `2` when Zedbee cannot complete a required check. Treat an incomplete result as unknown, not a pass.

For coding agents and other tools, JSON is also available through `--format json`. Both JSON and SARIF exports contain the complete report. See [CI setup details](docs/cli-reference.md#committed-branch-scans-in-ci) and the [reporting guide](docs/reporting.md).

## Use Swarm with a coding agent

Run `zedbee agent` to read the scan, repair, and verification workflow. To make it available as a repository skill, preview `zedbee agent --install codex` or `zedbee agent --install claude`, then add `--yes` to install. Existing skill files are preserved. Invoke `$zedbee` in Codex or `/zedbee` in Claude Code; other agents can read the output of `zedbee agent` directly.

The workflow guides the agent through the complete report, authorized repairs, relevant tests, and a rescan of the updated staged or committed proposal. It preserves unrelated work and reports incomplete analysis explicitly. See [agent workflow setup](docs/cli-reference.md#agent-workflow).

## Before you adopt it

Source analysis runs locally. Dependency vulnerability checks send package names and versions to OSV, not source code. Usage telemetry sends explicit command metadata through Cloudflare to PostHog unless disabled. Interactive commands can also check npm for updates. The [privacy guide](docs/privacy.md) explains network use, temporary files, and report contents.

The security checks cover specific unsafe patterns. They cannot identify every vulnerability or determine whether an AI's implementation matches your intent. See [security coverage](docs/structural-security-coverage.md) and [supported projects and limitations](docs/support.md).

The command line is the supported interface. The [programmatic API](docs/cli-reference.md#experimental-programmatic-api) is experimental.

## Documentation and help

Start with `npx zedbee doctor` if setup or a scan isn't working.

- [CLI reference and troubleshooting](docs/cli-reference.md)
- [Benchmark results and measurement environment](https://github.com/zbiles/zedbee/blob/main/bench/README.md)
- [Website](https://zedbee.dev)
- [Bug reports](https://github.com/zbiles/zedbee/issues)
- [Report a security vulnerability privately](SECURITY.md)

## License

Zedbee is source-available under the [PolyForm Small Business License 1.0.0](LICENSE).

Zedbee is free to use and modify for businesses with fewer than 100 employees and contractors combined, and prior-year revenue below US$1 million in 2019 dollars, adjusted for inflation. These limits include related organizations as defined by the license. Commercial licenses are available for organizations outside those limits.

See the [licensing guide](docs/commercial-licensing.md) or email [licensing@zedbee.dev](mailto:licensing@zedbee.dev).
