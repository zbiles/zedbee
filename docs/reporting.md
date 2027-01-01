# Reporting and enterprise export

## Safe analyzer diagnostics

`zedbee scan --debug` and `zedbee fix --debug` add runtime and stage
timings to stderr without changing the selected report format, findings, or exit
status. Analyzer failures include the check, operation, failure category, managed
engine identity, and available snapshot or exit metadata. Categories distinguish
startup, execution, cancellation, abnormal exit, invalid response, and cleanup
failures. Ordinary output remains unchanged when the flag is absent.

Typed-lint failure reports identify the failing repository-relative file when
known, the exception type, and a validated managed rule ID when available. A
recognized engine crash includes a fixed, source-free explanation of the actual
error; arbitrary exception prose is never forwarded. These details also remain
available in JSON with `--source omit`. When the failing file is unknown, the paths
describe the requested batch, not files missing TypeScript project coverage.

These diagnostics exclude source text, raw analyzer stdout/stderr, exception
stacks, and absolute repository or temporary paths. Expected incomplete-input
messages can still identify affected repository-relative files in the report.
Use diagnostics to investigate an incomplete result; they do not make that result
a pass. Check the report's source-excerpt settings before sharing the report itself.

An installation error describes what the local checkout could not resolve.
Its JSON `diagnostic.snapshot` identifies the analyzer role (`baseline` or
`target`). The legacy `error.snapshot` value `last-commit` points to the
baseline and `staged` points to the target, including in a committed comparison.
For a failed baseline within a merge, `error.comparisonParent` identifies the
parent commit when available. The terminal combines matching installation
problems across checks and names the affected checks. JSON retains the individual
records and exit status.

## Managed fix plans

A managed fix JSON preview is source-free and contains no replayable patch. It reports only repository-relative paths,
selected checks, counts, finding IDs, scopes, unstaged-change flags, approval
state, and source-free apply issues. Source text, replacements, hashes, and
private execution material are excluded. `zedbee fix --format json` previews
without writing; `zedbee fix --yes --format json` applies and includes the
result. See the [managed-fixes guide](managed-fixes.md).

Large human-readable plans may receive a complete temporary JSON plan path.
That path is printed only after persistence succeeds, maintenance warnings are
non-blocking, and the file follows the same configured temporary-report cleanup
age. Redirect explicit JSON when durable fix-plan metadata is required.

## Automatic terminal output

An automatic scan (`zedbee scan` or `zedbee scan --format auto`) always writes a complete versioned JSON report to operating-system temporary storage. A pass with zero findings still receives a report. Its complete report path appears once on its own logical line after the final result, only after a complete report exists. Long paths may visually wrap in a narrow terminal without inserting line breaks. A wide ordinary TTY uses branded Ink. A narrow terminal, redirected output, CI, `TERM=dumb`, or screen-reader output uses a linear ANSI-free result.

Automatic output shows up to 25 findings by default, with blockers first. Blocking parse, unresolved-input, and supported compiler-configuration failures precede unsafe/implicit-any findings; independent secrets and structural-security blockers also take priority. Omitted findings are counted by check and rule, with complete details in the full report. This ordering does not establish that one finding caused another, and the JSON/SARIF ordering and every finding remain unchanged. In staged mode, unresolved imports receive general staged-diff guidance; it does not assert that an importer has unstaged edits or that a previous staging command failed. That preview limit applies only to findings. Counts, disclosures, incomplete checks, report warnings, guidance, and report paths remain complete. Explicit `--format ink` is a bounded preview using the same limit, but writes a temporary report only when its finding preview overflows. Fixing only the visible preview is insufficient; read the complete report and address every applicable finding.

The result names skipped checks and groups them by reason. Repository settings
can exclude every eligible file for a check, or the selected changes can have no
supported inputs for it. A check that applies but cannot finish appears under
incomplete checks. JSON retains each check's status and reason.

Configure the limit and maximum report age without making any lockfile changes:

```jsonc
{
  "schemaVersion": 2,
  "reporting": {
    "source": "interactive",
    "terminalFindingLimit": 25,
    "temporaryReportMaxAge": "24h",
    "agentGuidance": {
      "opening": "Use the complete report as the source of truth.",
      "nextStep": "Fix every blocking finding, then run Zedbee again.",
    },
  },
}
```

`terminalFindingLimit` defaults to 25; set it to any positive integer or `"all"` to show every finding. `temporaryReportMaxAge` defaults to `"24h"` and accepts positive whole-number durations such as `"30m"`, `"24h"`, and `"7d"`. Temporary reports become eligible for cleanup at the configured age. Later scans clean the current checkout and may also clean reports registered by newer versions from other checkouts. Cross-checkout cleanup is bounded and best effort; older reports with unknown retention are cleaned only when their own checkout runs maintenance. The operating system may remove them sooner. These handoffs are not archives. This configuration example is illustrative; `zedbee init` writes editable recommended guidance. `opening` and `nextStep` can be blanked independently with `""` to hide that heading/message. Complete-report lines remain when a configured message is blank.

The **current maintenance request's age policy** applies to all tracked scan and
fix reports at the same canonical checkout directory. For example, a 21-hour-old
report survives a passing scan with `24h`, but a later scan or fix request with
`1h` may remove it. The expiry policy is not stored separately per report. Linked
worktrees with different physical checkout roots have separate directories;
branches and scan/fix invocations at one root share a directory. Capacity refusal
does not evict younger reports, and unknown files are preserved when lifecycle
state cannot be recovered. This behavior does not establish the cause of any
previously missing report.

With `--debug`, the local stderr diagnostics include a bounded
`reportMaintenance` record: effective maximum age in milliseconds, protocol
version, the number of reports actually removed after expiry, the number of
expired tracked entries already missing, lifecycle-state recovery status, and
write/capacity outcome. An already-missing entry is not counted as a removal and
has no inferred cause. These observations contain no report content, filenames,
repository paths, or report paths, and are not telemetry. They describe this
maintenance request only and are absent without the opt-in flag.

The temporary JSON report follows the disk source-excerpt policy, not the interactive preview policy. The default `"interactive"` policy can show source excerpts live in Ink but omits ordinary excerpts from disk. Set `source` to `"always"` or pass `--source include` to persist them; `"never"` or `--source omit` omits them. Secret content is always redacted.

Cleanup and write warnings are non-blocking report-maintenance diagnostics and do not replace the scan's normal outcome. A cleanup warning identifies a safely validated path when possible. A report failure prints no path or configured guidance, restores every finding, preserves the canonical scan outcome, and shows the fixed `REPORT UNAVAILABLE` alert twice—above and below the result. `REPORT DELIVERY WARNING` is a detail panel for report-maintenance information, not the fixed failure alert.

## Explicit complete exports

Explicit text (`--format text`), JSON (`--format json`), and SARIF (`--format sarif`) output remains complete and never uses the terminal finding limit. This complete-export guarantee does not include forced Ink:

```bash
npx zedbee scan --format text > zedbee-report.txt
npx zedbee scan --format json > zedbee-report.json
npx zedbee scan --format sarif > zedbee.sarif
```

To retain an investigation artifact outside OS temporary storage while preserving
the scan's exit status (including with shell `errexit` enabled):

```sh
status=0
npx zedbee scan --format json > ./investigation-report.json || status=$?
exit "$status"
```

Use `--format sarif` with the same pattern for SARIF. Choose a durable destination
and manage its access and retention yourself; a temporary handoff path is not an
archive.

These explicit formats create no sidecar or automatic temporary report. Text is stable human-readable output, JSON is Zedbee's versioned machine contract, and SARIF is the enterprise interchange format. Redirect explicit JSON or SARIF when durable output is required. Coding tools that receive a complete-report path must process it and respect exit code 2 as incomplete required analysis; they must not treat a preview or an incomplete scan as clean.

For a clean CI checkout, fetch the intended base ref and export an explicit committed comparison:

```sh
git fetch --no-tags origin main
npx zedbee scan --base origin/main --format sarif > zedbee.sarif
```

Ordinary `scan` remains an index comparison and sees no changes when a clean checkout's index matches `HEAD`. `--base origin/main` reports `mode: "base"`, the requested base, the resolved unique merge-base commit, committed `HEAD` as the target, and the number of changed paths between those commits. The base ref and sufficient ancestry must already exist locally; Zedbee never fetches automatically. Missing shallow history is reported as incomplete with exit code 2. Terminal output includes a bounded preview of changed range paths and per-check scope. The changed paths identify the comparison, not every input an analyzer read; project graphs and configuration can extend beyond them. Where available, bounded check-specific selected paths or paths that caused broader analysis are shown separately. Cached results identify reuse and omit selection details that are not stored in the cache; rerun with `--no-cache` to show selected paths where available. Skipped or incomplete checks do not claim completed coverage. Base-mode policy and source come from committed `HEAD`, never staged, unstaged, or untracked checkout files. `fix --base` is intentionally unavailable because committed report inputs are immutable.

## SARIF 2.1.0

For enterprise ingestion, redirect the SARIF format your workflow consumes:

```bash
npx zedbee scan --format sarif > zedbee.sarif
```

`--format sarif` emits one complete report in SARIF 2.1.0. It is non-interactive, ANSI-free, deterministically ordered, and suitable for enterprise ingestion. The report includes the Zedbee tool and rule metadata, every canonical finding, stable finding fingerprints, repository-relative locations, attribution evidence, network disclosures, and incomplete-check notifications.

SARIF is a structured representation of the same scan, not a different policy decision. It retains Zedbee's normal exit status:

| Code | Meaning                                                  |
| ---: | -------------------------------------------------------- |
|  `0` | Scan completed with no blocking findings.                |
|  `1` | Scan completed and repository policy blocked the commit. |
|  `2` | Zedbee or an enabled check could not complete.           |

For incomplete scans, the SARIF invocation has `executionSuccessful: false`, and each incomplete check is recorded in `toolExecutionNotifications`. A warning disposition can permit a commit under the configured policy, but it remains visible in the report; consumers must not treat incomplete analysis as a clean scan.

Explicit output is complete even when automatic terminal presentation is constrained: terminal finding limits never abbreviate explicitly requested text, JSON, or SARIF. Future terminal presentation changes do not alter this export contract.

SARIF follows the configured source-excerpt policy. Redirected SARIF omits ordinary source excerpts by default; use `--source include` to opt in, `--source omit` to suppress them, or configure `reporting.source`. Secret findings remain redacted in every format. Index-mode SARIF uses the exact staged Git-index snapshot; base-mode SARIF uses committed `HEAD`. Neither observes later working-tree edits.

SARIF columns use UTF-16 code units, declared by `run.columnKind: "utf16CodeUnits"`. Diagnostic locations retain their original ranges. Permitted source excerpts appear in `result.properties["zedbee/sourceExcerpt"]` with `line`, `text`, `redacted: false`, and `truncated`; the existing `sourceExcerptTruncated` property also records truncation. Excerpt text is a sanitized display line: tabs expand to spaces, unsafe characters are replaced, and long lines may be truncated. It is therefore not emitted as a SARIF `region.snippet` or `contextRegion`. Redacted and omitted excerpts expose no source text.

Experimental project ESLint adds optional `eslintAnalysis` metadata to its lint
check result: `version`, `checkedFiles`, `ignoredFiles`, `excludedFiles`, `baseline` (`compared` or
`new-coverage`), and `messages` (`redacted` or `full`). Both snapshot sides use the
reported target-installed toolchain. Zero checked files means skipped coverage,
not a successful lint run. A requested full-message policy without its separate
local permission remains `redacted` in the actual result.

### Diagnostic message detail

Managed diagnostics default to contextual messages so module, member and function descriptions can explain the finding. Use `zedbee scan --messages source-free` to request source-free explanations. Set `reporting.messages` in repository configuration for the default. The command-line choice overrides that default.

Contextual mode names the variables, members and types in TypeScript and lint messages, for example `Type 'number' is not assignable to type 'string'`. Quoted text and long numbers inside a type appear as `…`, so a literal type reads `"…"`. TypeScript's first sentence is shown, without the longer explanation below it. Details that are not clearly names or types, such as paths or code, are shown as `[redacted detail]`. React entity messages list the built-in escape alternatives. Custom React `forbid` characters and alternatives are not a raw-message bypass. Source-free mode deliberately retains placeholder redaction for contextual substitutions. Validated complexity findings include their numeric score, effective limit, and baseline score when worsening, without adding entity names to the prose.

JSON and terminal output use the same reviewed message. A finding's optional `messageRedaction` metadata explains withheld detail. This affects presentation; severity, attribution, stable finding IDs and fix selection use the underlying observation. Source excerpts have their own control. Project ESLint's full-message permission is separate.

A `project-delta` finding means a diagnostic is new in a validated comparison; it is not an exact causal trace. If required installation inputs are unavailable, Swarm reports an incomplete check with setup guidance rather than claiming the commit introduced a source error. A required incomplete check prevents a misleading pass. Other completed checks still report their results.

The managed source-free option does not override separately authorized full project ESLint messages. When sharing a report from project ESLint mode, also set `reporting.projectEslintMessages` to `"redacted"`.

## Local scan timing diagnostics

JSON reports can include an optional `diagnostics` object with its own `schemaVersion: 1`, `scope: "scan-run"`, the actual installed Swarm version, and bounded performance statistics. Older reports without this object remain valid. `zedbee scan --debug` also writes these statistics to stderr.

Elapsed check time can include worker waiting. Queue time measures waiting for a worker; worker time measures execution wall time, including operating-system scheduling. These values overlap and are not analyzer CPU measurements. The scope ends with scan-run cleanup; later CLI rendering and shutdown are separate command-stage timings. Missing measurements stay absent, and `partial` identifies incomplete measurement.

This metadata contains only allowlisted check identities, numeric phase/cache/queue/worker statistics and execution-mode information. It contains no source, workspace names, process arguments or environment values, and does not add fields to telemetry. Optional diagnostic failures do not alter findings or the scan outcome.

For staged scans, a terminal notice lists up to ten selected paths whose working
copies differ from the selected index, including restored staged deletions. The
scan uses the staged versions. Files with only unstaged changes are not included
in this notice, and the notice does not infer the cause of any finding.
