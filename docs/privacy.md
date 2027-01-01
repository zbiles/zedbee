# Privacy and Data Handling

## Usage telemetry

Zedbee CLI usage telemetry is **enabled by default**, including in CI. Interactive
`zedbee init` includes an **Enable usage tracking** checkbox near the end of setup:
“Share usage, issue types and AI tool detection to improve Swarm.” It starts checked
unless you have already opted out. Applying setup saves the choice for this local
installation; cancelling leaves it unchanged. Setup sends no event before the
choice is saved. No standalone startup notice is printed.

Environment opt-outs override the checkbox. Noninteractive `init --yes` preserves
your existing preference. To disable collection before first use, set `ZEDBEE_TELEMETRY_DISABLED=1` or `DO_NOT_TRACK=1`. You can also
persist a local preference:

```bash
npx zedbee telemetry disable
npx zedbee telemetry status
npx zedbee telemetry enable
```

These management commands are not tracked. `status --format json` provides the
effective setting, its reason, detected environment and any existing local ID.
Environment disable overrides win over a saved enable preference. `init --yes`,
package updates and reinstallations do not reset your saved opt-out. Removing
your user state directory removes the preference. Repository configuration
cannot enable telemetry for someone who disabled it.

Only explicit metadata is sent to `https://telemetry.zedbee.dev/v1/events`, a
Cloudflare collector forwarding approved events to hosted PostHog:

- command/event names, random event/run IDs, UTC timestamp and duration;
- Zedbee version, Node major version, OS family and CPU architecture;
- detected CI provider, generated-hook marker, staged/base scan mode and output format
  (working-tree scans send no usage telemetry);
- scan outcome, whether input was empty, built-in profile/custom indicator,
  configured enabled check IDs, executed check IDs and finding count;
- bounded counts by exact bundled rule ID, check and severity, plus completed
  check IDs and explicit missing/truncated-detail indicators;
- inferred caller tool and its evidence source, all supported repository tools
  detected by filename presence, generic agent instructions and detection coverage;
- setup outcome/profile/hook type, or fix outcome and aggregate applied/skipped counts;
- a random user-local installation ID for local commands, or an ephemeral random
  command ID for CI. No persistent local ID is sent by detected CI invocations.

Source code, paths, file hashes, reports, snippets, raw errors, secrets,
dependency names, repository URLs/names, branch names, Git identities, hostnames
and raw environment-variable contents are not collected. No npm-install script
sends telemetry. Help, internal service/hook-management commands and the
programmatic API do not initialize telemetry. `check_ids` describes executed,
non-skipped checks; `enabled_check_ids` describes checks enabled globally or by
any configured file override, even on empty input or when checks are skipped.
Scan profiles are `fast`, `recommended`, `thorough`, or `custom` when resolved
check settings differ from the selected built-in profile, or file overrides or
path exclusions customize the suite. Explicit settings matching built-in defaults
retain that profile. This summary uses the policy already resolved from the
Git index (staged scans) or target
commit (base scans); no settings or paths are sent. It is omitted if configuration
cannot be resolved. Setup profiles describe setup choices.

Rule IDs identify issue types, not individual occurrences. Public GHSA and CVE
advisory IDs can be included for vulnerability findings; package names and
installed dependency versions are excluded, although the advisory can imply an
affected package family. Readable labels come from Zedbee's bundled catalog.
Counts represent appearances across scans and can repeat the same underlying
issue. Oversized or unrecognized rule breakdowns are explicitly marked incomplete.

Repository tooling detection checks only known marker names at the repository
root and invocation-directory ancestors within it, including ignored/untracked
markers at those locations. It does not read their contents or inspect home
directories. Supported markers include `.codex`, `CLAUDE.md`, `CLAUDE.local.md`,
`.claude`, `.cursor`, and `.cursorrules`; `AGENTS.md`, `AGENTS.override.md`, and
`.agents` are generic signals. These describe the current checkout even for a
committed-base scan; finding analysis still uses its selected snapshot.
Symlinks, inaccessible locations and exhausted detection budgets leave partial
or unavailable coverage. An empty list does not establish that AI was unused.

Caller hints reduce the presence of a valid `CODEX_THREAD_ID` or `CLAUDECODE=1`
to fixed tool names; the original values are excluded. Inherited or conflicting
hints remain visible as ambiguous context. Repository tool lists are independent
of the inferred caller. Cursor markers identify repository tooling; its caller
remains unknown without a validated runtime signal. No model attribution is collected.

CI is detected from `CI`, `GITHUB_ACTIONS` and `GITLAB_CI`; custom runners can set
`ZEDBEE_TELEMETRY_CONTEXT=ci`. Detection is best-effort. No terminal or redirected
output alone does not imply CI. Set the disable override pipeline-wide when you
do not want disposable runners to collect usage. CI activity is reported
separately from local installation counts. Neither is an exact count of people.

Local settings and the bounded event outbox are stored under
`$XDG_STATE_HOME/zedbee/telemetry` when that variable is absolute, otherwise
`~/.local/state/zedbee/telemetry`. The outbox holds at most 100 events / 256 KiB
plus an owner-restricted detail store capped at 100 records / 256 KiB. Detail
records use random event IDs, expire after seven days, and can only enrich a
currently pending, enabled parent event; they cannot be sent independently.
Current CLI versions use a separate `state-v2.json` preference/outbox file,
`details-v2` directory and permanent, zero-byte kernel lease files. The operating
system releases a lease when its process exits, including after a crash; no PID
or recovery-marker deletion is needed. Older CLI state, outboxes and recovery
markers are left untouched so concurrent older writers cannot corrupt current
state. Existing installation IDs and opt-outs are carried forward, and a later
old-version opt-out also suppresses current collection. Explicitly enabling the
current version acknowledges the old preference as it exists at that moment;
a subsequent old-version opt-out wins again. Old queued events remain owned by
the older sender and are not copied into the new outbox. Older versions cannot
read a current-version opt-out: when running both generations, disable each
version or use the environment opt-out for all invocations.
The ordinary outbox retains events
for up to seven days; expired events are discarded during subsequent activity
and are not sent. Files request owner-only POSIX permissions; Windows relies
on the user directory's access controls. Unreadable/corrupt preferences suppress
collection; `zedbee telemetry disable` replaces a corrupt file with an opt-out. Lock contention, offline requests and collection failures never
change command results. Local sending happens in a short-lived detached process;
CI uses memory only and waits at most one additional second on normal exit.
Interrupted commands do not wait for telemetry. JSON/SARIF stdout is unchanged.

The collector does not forward your source IP or user-agent to PostHog and
requests no geographic enrichment. Local usage creates a PostHog person profile
keyed by the random installation ID so its associated events can be deleted.
No name or email address is collected or added to that profile. CI events do not
create person profiles. Cloudflare necessarily
receives connection metadata and may use the IP briefly for abuse limiting.
Random persistent identifiers are pseudonymous, not a guarantee of anonymity.
The collector can discard events by metadata rules or quotas; it does not use
those controls to collect additional categories of information.

The initial deployment uses PostHog Free, which provides a one-year event-query
window. That window is not a guarantee of physical deletion after one year;
account retention and event-deletion procedures must be verified before the
telemetry-enabled release. Disabling clears queued local events but cannot
recall requests already in flight or delete data previously received. For a
request to remove local-ID-associated data, contact
[security@zedbee.dev](mailto:security@zedbee.dev) privately with only the local
telemetry ID shown by `zedbee telemetry status`.

Run these commands on the same computer and operating-system user account where
you used Zedbee:

```sh
npx zedbee telemetry disable
npx zedbee telemetry status
```

Send only the value labeled **Local telemetry ID**. Disabling telemetry preserves
that ID and stops future collection; it does not delete previously received data.
Repeat this for each computer or user account you used. If you removed the saved
telemetry state, the old ID cannot be reconstructed. Do not send source,
credentials or reports. Ephemeral CI IDs cannot be associated with a person for a targeted
per-person deletion request. Provider backups follow the provider's deletion
policy.

Telemetry controls are separate from OSV vulnerability scanning and update
notifications; disabling telemetry does not disable either of those features.

## Local snapshot processing

Index mode materializes two temporary representations: committed `HEAD` and the exact staged Git index. It does not scan later unstaged working-tree edits. Source excerpts are read from that exact index snapshot, so an excerpt cannot be replaced by later working-tree content. An intent-to-add entry supplies no staged file content and is excluded as unstaged. Staged Git LFS pointers and submodule pointers cannot be inspected and make the scan incomplete. Binary assets remain allowed, but binary paths selected by enabled source, formatting, or vulnerability checks are incomplete rather than silently skipped. Every affected path is reported; intentional suppression is configurable with `exclusions`.

Explicit base mode (`scan --base <ref>`) instead materializes the unique merge-base commit and committed `HEAD`. Selected repository source, configuration, and excerpts come only from those immutable commit trees; staged, unstaged, and untracked source edits are not selected scan inputs. The permitted supporting dependency reads are described below. The base ref and common history must already be available locally. Zedbee performs no automatic network fetch, and missing shallow ancestry produces an incomplete result with exit code 2.

Snapshot paths are validated under a Zedbee-owned temporary directory, selected repository links may not escape it, and cleanup is attempted before the command returns once execution has stopped. Ctrl+C, a stop signal and a closed terminal also clean up. If the process is killed outright, its snapshot stays until a later scan, which removes your own leftover `zedbee-*` scan directories once they are more than a day old, up to four at a time. Unproved execution cleanup retains snapshots and makes the scan incomplete. Cleanup failure may disclose one validated Zedbee temporary directory so the invoking human or agent can inspect exactly what remains; resolve the execution/cleanup problem before removing it. If Zedbee cannot safely validate the directory's identity, it reports no path and instead directs the operator to inspect the OS temporary directory for stale `zedbee-snapshot-*` directories. Correct permissions, locks, or filesystem problems before retrying: a persistent cause can make later cleanups fail and leave additional snapshots.

Local analyzers receive protected snapshot paths, selected checked source bytes, and managed inert configuration. Zedbee does not run package-manager lifecycle scripts, project commands, or remediation. The sole executable project-configuration exception is explicitly trusted project Prettier mode, described below.

TypeScript and typed lint can also capture supporting dependency inputs through constrained installed project `node_modules` and bundled TypeScript resolution boundaries. These are permitted local dependency reads outside the selected source snapshots. Captured content supports analysis in memory; only validated input fingerprints and normalized observations may enter the scan cache. Knip's captured inputs remain snapshot-only. Setup and diagnostics (`init` and `doctor`) may read working-copy configuration.

Consented `init --formatting copy` evaluation uses one temporary working-copy capture across its configuration scopes. The capture includes repository files and the installed dependency closure declared by package manifests; it excludes Git metadata, `node_modules` traversal, and common cache directories. Installed packages are copied through bounded declared dependency lookups. Capture limits are 128 MiB in total, 32 MiB per file, 20,000 input records, 1,024 package roots and 4,096 package dependency edges. Unsupported layouts or exceeded limits make one-time import unavailable. Configuration references resolve from their containing config, and contained file symlinks retain their relative module context.

Imported settings carry only input fingerprints, not copied source. Setup checks captured source inputs after execution and rebuilds the bounded inventory before writing. This conservative check can require another preview after an unrelated included file changes, or after a declared optional package is installed or removed. The capture is removed after verified worker cleanup; it remains if execution cleanup cannot be proved. Trusted configuration can still read external files, time, environment or network data with the user's permissions: those arbitrary dynamic inputs are outside this captured inventory and are not made deterministic by consent or fingerprinting.

## Local analyzer service

CLI scans and fixes normally share a private service for the current installation and Node runtime. It starts lazily, uses owner-restricted local sockets or Windows named pipes, and authenticates peers before accepting bounded source-bearing requests. Installed production contents are freshly checked when acquiring the service. No repository configuration can select a service endpoint, executable, worker module or ownership capability. This is local IPC, not a network upload or an operating-system sandbox; processes retain the invoking user's permissions.

Each analysis session freshly acquires its selected source bytes and clears source/project state on release. Engine modules with supported cleanup can remain loaded; compiler-backed React checks require worker retirement to release the upstream private source cache. Source, parsed programs and working-file formatting inputs are not a persistent service cache. Service discovery records contain protocol/content identity, a random instance and an authentication secret under owner-only permissions; they contain no source. Source-free coordination files can remain after shutdown, including an inert zero-byte completion file if a management client dies.

`scan --no-service` and `fix --no-service` close a local executor with the command. `service status` creates no state; `service stop` stops active work and waits for native cleanup. Automatic replacement after an upgrade lets existing sessions finish before cleanup and replacement. The service also stops after five idle minutes. Snapshot deletion waits for execution cleanup, including an independent native cleanup proof after lost IPC. If cleanup cannot be proved, snapshots remain and the scan is incomplete. Correct the reported cause before retrying or removing them.

## Working-file fixes

Managed fix analysis uses the same isolated staged snapshots, then previews the
current working files that have supported candidates. Public managed fix plans
and results are source-free and contain no source text, replacements, hashes,
absolute repository paths, or replayable patches. Source-bearing candidate data
exists in the invoking process and bounded analyzer-session messages long enough to produce, validate and apply an approved plan. Formatting workers receive the complete current working source; that source is cleared with their session.

`zedbee fix` writes only validated working files. It does not stage or commit.
Exact lint and React edits are rejected when they overlap unstaged work;
selected Prettier formatting intentionally processes the complete current
working file, so it can reformat unstaged work. Review the working-tree diff
before staging anything.

When a project's formatting engine is trusted, that project's Prettier,
configuration, and plugins run in a dedicated child process over a disposable
mirror of the selected snapshot. The mirror and worker are owned by the scan or
fix and are removed afterward; project-format results are not persisted in the
observation cache. Trusted plugin and configuration code can still read files or
use the network with the user's permissions, so consent is an ongoing decision.
Configured connection tokens and `NODE_OPTIONS`/`NODE_PATH` are not inherited by
the worker.

## Secrets

Secrets are always redacted, including when source excerpts are enabled by repository policy or CLI override. Zedbee passes changed snapshot text directly to Secretlint's in-process API with its own fixed preset; it never loads `.secretlintrc` or executable project configuration. Secretlint results are immediately reduced to rule and location metadata. Raw secret text, match text, upstream messages, author data, and source lines never cross into Zedbee findings, events, text, JSON, source excerpts, or stable IDs. To distinguish a different secret replacing existing debt at the same rule and location, Zedbee computes a per-scan HMAC over the exact source range with a random key. The digest and key are ephemeral and are not rendered, cached, or persisted.

## Online vulnerability scanning

Zedbee's online-only OSV API client sends these metadata categories to `api.osv.dev`:

- package names;
- exact versions;
- the npm ecosystem identifier.

Repository source code and file hashes are not sent. Zedbee emits the service/category disclosure before scheduling online execution and persists it in Ink, text, and JSON results. File-scoped availability overrides are rejected.

There is no offline database mode. `checks.vulnerabilities.onUnavailable` controls an actual OSV outage or offline machine: `block` fails closed with an incomplete scan, while `warn` reports the incomplete check and permits the commit if no other policy blocks it. `zedbee init` asks for this choice whenever vulnerability scanning is available.

## Update notifications

Interactive CLI commands may request `https://registry.npmjs.org/zedbee/latest`
in a detached background process. This request retrieves Zedbee's public release
metadata; it does not send repository code, dependency lists, file hashes, or
the installed Zedbee version. npm receives ordinary connection metadata such
as the requesting IP address. Redirects are rejected, the response size and
request duration are bounded, and failures do not affect command results.

The updater stores only the check timestamp, release name/version, and optional
Node.js engine requirement in `zedbee/update.json` beneath `XDG_CACHE_HOME`
(when absolute), or `~/.cache` otherwise. This cache is separate from scan
observations. Checks are attempted at most daily during ordinary use, including
after a failed request; concurrent workers share a refresh lock. A failed check
keeps the release that was already known. The cache is ignored when the last
check was more than seven days ago. No update is automatically installed.

Set `ZEDBEE_NO_UPDATE_CHECK=1` or `NO_UPDATE_NOTIFIER=1` to prevent both requests
and notices. CI, redirected output, JSON, SARIF, and help/version-only invocations
do not start an update check. Update information is informational terminal output
and is not included in scan findings, temporary reports, or structured exports.

## New worktree installs

The first commit, scan or fix in a new Git worktree runs the project's own
package manager to install the packages its lockfile records. That can contact
the registries the project uses and run its install scripts, as an install in
the main checkout does. It never runs in CI or when
`ZEDBEE_WORKTREE_INSTALL=off`. See [new worktrees](cli-reference.md#new-worktrees).

## Scan cache

Syntax entity names, including quoted member keys and lexical owners, and Knip issue names become deterministic opaque digests before attribution or cache persistence. Structural ownership markers remain available for comparison, without retaining the original names. Prior cache payload versions are rejected; upgrades do not retroactively erase old cache files or exported reports.

Managed TypeScript, lint, React, dead-code, and dependency-architecture diagnostics default to contextual local messages. Messages keep names that help explain the problem: packages, exports, modules, variables, members and types, and the files of an import cycle. Quoted text and long numbers inside a type are replaced with `…`, and detected secrets are removed. A message is hidden when its details are not clearly names or types. Local terminal output and JSON or temporary reports can therefore contain source-derived names. Secret detection is best-effort; unsupported or uncertain detail is withheld with a redaction reason. For strict source-free output, set `reporting.messages` to `"source-free"` or pass `--messages source-free`. This setting is independent of source excerpts: use `--source omit` as well when sharing a report that must contain neither diagnostic names nor source lines.

Missing-installation diagnostics follow the same message policy. Contextual final local reports can identify a declared package and workspace after bounded review of their captured declaration context. Uncertain or sensitive identifiers are withheld. Ordinary progress events retain generic installation guidance in both policies.

Diagnostic details are bounded to the current scan and reviewed before crossing analyzer IPC. Persistent analysis caches and ordinary progress events retain source-free diagnostic prose; private comparison digests preserve semantic matching without storing original messages. A contextual scan may rerun the affected analyzer on a cache hit to recover details from immutable inputs. Telemetry never receives diagnostic prose or source names. Native project ESLint retains its separate full-message consent requirement. Existing cache files and previously exported reports are not retroactively erased by an upgrade.

When enabled, the content-addressed cache stores only schema-validated normalized observations and integrity metadata from audited analyzers. TypeScript, lint, and Knip entries include private input fingerprints: content digests, scoped path identifiers, directory listings, and missing-file observations. Knip's scope remains the selected snapshot, including guards against installed packages entering resolution; its captured filesystem does not grant access to outside source bytes. Captured bytes remain in memory for analysis and are not saved in this cache. Zedbee rechecks fingerprints before reusing results; incomplete metadata disables caching for that result. Each internal Knip worker exits before its snapshot is released. New or unknown checks remain uncached until their inputs are audited. Installed engine identities come from the package metadata shipped with the active installation; missing identity metadata disables caching for that check. The cache must never store source, detected secret values, raw analyzer output, absolute snapshot paths, or online response bodies. Corrupt, ineligible, or incompatible entries are treated as misses.

To start faster, Node.js also keeps compiled copies of Zedbee's own code in `zedbee/compiled` in your cache folder. They contain nothing from your project. You can delete them at any time, or set `NODE_DISABLE_COMPILE_CACHE=1` to turn them off.

## Report source visibility

Interactive Ink shows ordinary source excerpts from the selected immutable target snapshot by default: the staged index in index mode or committed `HEAD` in base mode. Redirected text, JSON, and SARIF source excerpts are default off. This means ordinary selected source may be visible to the human or agent that invokes an interactive scan; use `--source omit` to suppress it. Use `--source include` to opt text, JSON, or SARIF in, or set repository policy to `always`; an explicit CLI choice overrides repository policy for that scan. SARIF follows the same source-excerpt policy and never exposes secret finding content.

Automatic scans always write their complete JSON report to protected operating-system temporary storage, including passes with zero findings. Forced `--format ink` writes one only when its finding preview overflows. Zedbee requests owner-only POSIX permissions (directory mode `0700`, file mode `0600`) where supported and relies on user-specific OS temporary-storage protections on other platforms. `reporting.temporaryReportMaxAge` defaults to `"24h"`. Temporary reports become eligible for cleanup at the configured age. Later scans clean the current checkout and may also clean reports registered by newer versions from other checkouts. Cross-checkout cleanup is bounded and best effort; older reports with unknown retention are cleaned only when their own checkout runs maintenance. The operating system may remove them sooner. These handoffs are not archives. Use explicit JSON or SARIF output/redirection for a durable export.

Temporary-report storage uses a versioned repository namespace to isolate its locking protocol from older CLI writers. Older report files and lifecycle state are left untouched by the current protocol. They may require manual cleanup after all older CLI writers have stopped, or removal by the operating system.

Interactive source excerpts and disk persistence deliberately use separate source-excerpt policy decisions. By default, an automatic temporary report omits ordinary source, while Ink may show excerpts with the `interactive` setting; `always` or `--source include` permits persistence, while `never` or `--source omit` prevents it. Existing source options and CLI overrides apply to automatic reports. Secret content is always redacted under every choice.

Report cleanup and write warnings are non-blocking maintenance diagnostics. Zedbee prints a report path only after a complete file exists. If writing fails, it restores every finding to terminal output; if cleanup fails, it warns and discloses only a safely validated managed path when one is available.

## Agent and CI output

Explicit `--format text`, `--format json`, and `--format sarif` are complete surfaces with no terminal finding cap and no automatic report file. JSON and SARIF are stable machine surfaces; SARIF is emitted as a complete SARIF 2.1.0 report for enterprise ingestion. Both structured formats use repository-relative paths, deterministic ordering, stable finding IDs, explicit attribution evidence, and the same online disclosures as the interactive experience. ANSI decoration and animation are never included.

Project ESLint configuration and plugins require separate local execution trust.
Their diagnostic text is redacted by default. Full project messages require an
additional permission because they may quote source; when permitted, that text
may appear in terminal and local JSON reports. Revoking permission affects future
reports, not copies already saved. Arbitrary project diagnostic text, private
plugin rule names, source, and paths are excluded from telemetry. Supervised
processes provide cancellation and failure isolation, not a sandbox for trusted
configuration code.

The managed source-free option does not override separately authorized full project ESLint messages. When sharing a report from project ESLint mode, also set `reporting.projectEslintMessages` to `"redacted"`.

### Performance diagnostics

Completed scan telemetry can include bounded totals by check: elapsed, worker queue and execution milliseconds, cache hits/misses/bypasses, a changed-file-count bucket, execution mode, and approved incomplete-error codes. These retain everyday local usage. They contain no repository/workspace names, file paths, source, or raw error messages. Overlapping check durations are not CPU time or an additive scan-duration breakdown. Older clients may omit these details. Existing opt-out settings apply.

Temporary report maintenance uses the current invocation's age policy for all
tracked scan/fix reports at the same physical checkout. A later shorter policy
can therefore expire an earlier report; separate checkout roots are isolated.
OS or external cleanup may remove temporary files sooner. Use explicit JSON or
SARIF redirection outside OS temporary storage for durable investigation files;
see [reporting and exports](reporting.md#explicit-complete-exports).

The optional `--debug` maintenance record is local stderr output, not
telemetry. It contains bounded counts, effective age policy, protocol/state
recovery status, and write/capacity outcome, with no report contents, filenames,
or source/repository/temporary paths. Actual expiry removals and already-missing
tracked entries are counted separately; an external deletion's cause is unknown.
