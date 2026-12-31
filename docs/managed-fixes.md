# Managed fixes

`zedbee fix` rescans the current staged code, builds a fresh source-free plan,
and applies only approved managed fixes to working files. It never stages or
commits. Review the resulting working-tree diff, stage the changes you want,
and rescan before committing.

## Quick start

Preview every supported kind of fix:

```bash
npx zedbee fix
```

In an interactive terminal, the preview is followed by a confirmation. A narrow
TTY remains a framed interactive, scrollable UI where you can Apply or Cancel;
width changes the viewport, not the approval behavior. A non-TTY invocation
without `--yes` prints a linear preview and does not write. `--yes` is the
automation approval flag:

```bash
npx zedbee fix --yes
npx zedbee fix --yes --format json
```

The bare command selects all three fixable checks. A named selector limits the
fresh analysis and plan to only the selected check:

```bash
npx zedbee fix formatting
npx zedbee fix lint
npx zedbee fix reactCorrectness
```

`formatting`, `lint`, and `reactCorrectness` are the only supported selectors.
For example, `zedbee fix reactAccessibility` is rejected instead of silently
doing something else. Suggestions and all unsupported checks remain manual.

## What Zedbee can change

Both blocking and warning fixes are included when their check and rule are
enabled. Severity affects scan policy, not whether a safe supported fix may be
offered.

| Check              | Managed behavior                                                                                                   | Working-tree scope                                                 |
| ------------------ | ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------ |
| `lint`             | Applies only exact reported official fixes from Zedbee's bundled ESLint rules; ESLint suggestions remain manual    | Exact finding ranges, composed with non-overlapping unstaged edits |
| `reactCorrectness` | Applies only exact reported official fixes from the bundled React and Hooks rules; React suggestions remain manual | Exact finding ranges, composed with non-overlapping unstaged edits |
| `formatting`       | Runs managed Prettier after exact fixes                                                                            | Complete current working file, including unstaged work             |

ESLint and React correctness therefore apply only exact reported official fixes.
They do not run a broad `--fix`, apply suggestions, repair unreported debt, or
load project plugins and configuration. Prettier intentionally has whole-file
semantics: it formats the complete current working file, including unstaged
work in that file. Select `lint` or `reactCorrectness` alone when whole-file
formatting is not wanted.

When formatting uses `engine: "project"`, the same working-file semantics apply
but the bytes come from the selected project's installed Prettier, configuration,
and plugins rather than the bundled engine. A fix plan records the engine, the
validated installation identity, and the selected snapshot. Applying it
rechecks local trust and those identities; if the installation or the selected
staged snapshot changed, the plan is reported stale and the working file is left
untouched. There is no managed fallback for a project-formatting failure. One
pinned staged snapshot and one formatter session per project are shared for the
apply. Formatter and analyzer workers stop before their source snapshots are
removed.

For a file that receives both kinds, exact fixes run before selected
formatting. This preserves one deterministic order:

```text
current working bytes
  -> compose non-overlapping exact lint/React edits
  -> format the complete resulting working file
  -> atomically replace that working file
```

## Staged and unstaged examples

Suppose `src/value.ts` contains a staged extra semicolon, followed by a new
unstaged declaration. Bare `zedbee fix` can remove the exact staged lint error
and then format both declarations because formatting sees the complete current
working file. The Git index remains byte-for-byte unchanged.

If an unstaged edit overlaps the exact range Zedbee planned to replace, that
exact fix is marked as skipped before approval. Other safe exact fixes and
selected whole-file formatting remain applicable, including on the same file.

Zedbee also runs the same rules on the working text of a file with unstaged
changes. It skips an exact fix those rules no longer offer, such as `const` for
a variable that an unstaged line reassigns. A fix the working text already has
is left as it is, so running `zedbee fix` again before staging is safe.

Non-overlapping unstaged edits are preserved. Zedbee skips the remaining actions
for a file if it changes after the preview or if safe read, formatting, or
atomic write checks fail.

The plan describes `target: "index"` because findings come from the fresh staged
snapshot. Application still targets working files only. Zedbee never stages or
commits, so the staged proposal is not silently rewritten under a pending
commit.

## Preview and JSON

The unstaged-change annotation compares captured working bytes and executable
mode with raw blobs from the captured index. It does not invoke Git content
filters, text conversion, or external diff drivers. Files whose bytes differ
because of checkout conversion, such as line-ending normalization, are
conservatively annotated as having unstaged changes.

Working-file previews read at most eight files concurrently. Source capture is
limited to 4 MiB per file, and a larger file is skipped. It is also limited to
64 MiB across candidate files; exceeding that stops preparation before approval
or writes. A file that grows during
capture also requires a fresh preview. Working files must be regular files that decode as valid UTF-8. Zedbee skips a file that is missing, unreadable, too large, or a symbolic link, and still fixes the others.
Swarm compares the raw byte digest before applying edits and immediately before
replacement, so malformed or changed bytes cannot be silently rewritten.
Exact-edit mapping uses one character
diff per file with a one-second computation limit. If that limit is reached,
the affected exact fixes are reported as skipped; other applicable actions
remain in the plan.

A typical compact plan reports selected checks, fix-action and file counts,
unique blocking and warning finding counts, file paths, whether each file
already has unstaged changes, and finding IDs. Each exact edit is one fix; one
whole-file formatting action is one fix even when several findings lead to it:

```json
{
  "schemaVersion": 2,
  "command": "fix",
  "exitCode": 0,
  "applied": false,
  "plan": {
    "target": "index",
    "selectedChecks": ["formatting", "lint", "reactCorrectness"],
    "exitCode": 0,
    "summary": {
      "fixes": 3,
      "files": 1,
      "blocking": 1,
      "warnings": 2,
      "skipped": 0
    },
    "files": [
      {
        "path": "src/value.ts",
        "fixes": 3,
        "applicableFixes": 3,
        "skippedFixes": 0,
        "status": "applicable",
        "reasons": [],
        "hasUnstagedChanges": true
      }
    ],
    "items": [
      {
        "checkId": "formatting",
        "file": "src/value.ts",
        "findingIds": ["format-warning", "lint-error", "lint-warning"],
        "scope": "working-file",
        "fixes": 1,
        "blocking": 0,
        "warnings": 1,
        "status": "applicable"
      },
      {
        "checkId": "lint",
        "file": "src/value.ts",
        "findingIds": ["lint-error", "lint-warning"],
        "scope": "finding",
        "fixes": 2,
        "blocking": 1,
        "warnings": 1,
        "status": "applicable"
      }
    ]
  }
}
```

The JSON contains no replayable patch. Plans and apply
results are source-free metadata: they omit source text, replacements, base
content, hashes, absolute repository paths, and private execution material.
`--format json` without `--yes` is a deterministic, non-writing automation
preview with `applied: false`; adding `--yes` returns `applied: true` and a
source-free `result`.

Large interactive or text plans can persist the same complete source-free JSON
metadata in protected operating-system temporary storage. Maintenance warnings
do not change the fix outcome. The path is printed only after the report exists;
use explicit JSON redirection when an automation needs durable output.

## Partial progress, conflicts, and durability

Partial completion applies safe files, reports skipped fixes with the file,
issue kind, reason, and remediation, and exits 1. A conflict or stale file does
not roll back a different safe file. Files are validated and replaced
independently.
Inspect every reported issue before retrying.

When Zedbee cannot build a plan, it changes nothing, exits 2, and names the
reason on stderr, such as an invalid configuration or an unresolved merge.

A snapshot cleanup or worker shutdown failure exits 2 even when working files
were already changed. Text and JSON retain source-free applied progress and
identify the safe temporary path requiring cleanup. If worker shutdown cannot be
confirmed, Zedbee retains the snapshot rather than removing files a worker may
still use. Inspect the reported progress and path before retrying.

Zedbee writes the fixed text to a new file, then puts it in place of the old one.
The file keeps its permissions. It loses extended attributes, and a hard link to
it elsewhere keeps the old content.

A durability warning can mean the working file was replaced but Zedbee could
not confirm directory durability. That is partial progress with a nonzero exit;
do not retry automatically. Inspect the file and filesystem first.

When one fix provider cannot finish, Zedbee keeps that check visibly marked
incomplete but may still preview and apply actions produced by other providers
that completed successfully. The incomplete provider contributes no actions,
and the command exits 1 even when every approved trustworthy action succeeds.
If no trustworthy actions remain, the interactive screen is read-only. A
foundational failure that prevents Zedbee from building a trustworthy plan at
all remains exit 2 and is never applied.

| Status | Managed-fix meaning                                                                                                                                                          |
| -----: | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
|    `0` | Preview/cancellation made no writes, or every selected provider and approved file operation completed without an issue                                                       |
|    `1` | Some safe work may have completed, but at least one provider was incomplete or a conflict, stale file, formatting failure, write failure, or durability warning was reported |
|    `2` | Zedbee could not build a trustworthy complete plan, or worker/snapshot cleanup failed; inspect any retained applied progress                                                 |

## Review, stage, and rescan

After an apply, treat the working tree as developer-owned work:

```bash
git diff -- src/value.ts
git diff --cached
git add -- src/value.ts
npx zedbee scan
```

Review the full working-tree diff, stage only the intended result, and rescan
the newly current index. Re-running `zedbee fix` also rescans current staged
code and recalculates candidates; it does not replay a prior plan. If a conflict
was reported, resolve the overlap manually before building another plan.

For agents and CI, prefer `npx zedbee fix --format json` to inspect a plan and
`npx zedbee fix --yes --format json` only after policy grants write approval.
Check `applied`, the top-level `exitCode` (the same as the process status),
`plan.checks`, and every issue in `result`. Never infer that files were staged, never
commit automatically, and always review, stage, and rescan explicitly.
