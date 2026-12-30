export const phaseLimitations =
  "Repeated phase samples share one fixture-scoped analysis session; final session cleanup is outside phase timings. " +
  "These are not complete CLI timings. coldMs/warmMs are historical field names, not fresh/warm process guarantees. " +
  "Historical Secretlint and OSV substitutions remain; the snapshot phase measures cache-key hashing, not Git materialization.";

/** Text that is safe inside one Markdown table cell. */
export function cell(value: string | number | null | undefined): string {
  return String(value ?? "Not recorded")
    .replaceAll("|", "\\|")
    .replace(/[\r\n]+/g, " ");
}

export const phaseLabels: Record<string, string> = {
  snapshot: "Snapshot cache-key hashing",
  inspection: "Inspection",
  "adapter.structuralSecurity.collect": "Structural security (collection)",
  attribution: "Attribution",
  rendering: "Rendering",
  "adapter.formatting.execute": "Formatting",
  "adapter.lint.execute": "Lint",
  "adapter.types.execute": "Types",
  "adapter.cyclomaticComplexity.execute": "Cyclomatic complexity",
  "adapter.readabilityComplexity.execute": "Readability complexity",
  "adapter.structuralSecurity.execute": "Structural security",
  "adapter.secrets.execute": "Secrets",
  "adapter.duplication.execute": "Duplication",
  "adapter.dependencyArchitecture.execute": "Dependency architecture",
  "adapter.deadCode.execute": "Dead code",
  "adapter.reactCorrectness.execute": "React correctness",
  "adapter.reactAccessibility.execute": "React accessibility",
  "adapter.vulnerabilities.execute": "Vulnerabilities",
};

export function phaseLabel(name: string): string {
  if (!Object.hasOwn(phaseLabels, name))
    throw new Error(`Unknown benchmark phase: ${name}`);
  return phaseLabels[name]!;
}

export const historyIntroduction = `# Zedbee benchmark history

This is the single record of benchmark results and the environments that produced them. Runs are retained in chronological order; updates append a dated entry instead of replacing earlier measurements.

## Reading changes over time

Each run has its own machine details and timing tables. A change table compares it with the previous entry having matching CPU, memory, OS, architecture, Node version, and hosted-runner details. Positive changes mean slower; negative changes mean faster. Different environments are separate series, so the original GitHub run and the Mac run are not evidence of a code speedup or slowdown.

The original GitHub measurements have an unrecorded date and incomplete environment information. They remain visible as historical results and are not used for automatic regression comparisons.

## Run and record

Run \`npm run benchmark\` to compare against the latest entry with a matching recorded environment. With no matching entry, the command reports that a comparison is unavailable; it does not silently pass or compare with another machine.

Run \`npm run benchmark:update\` to measure and append a new entry, then review and commit this file. Existing entries remain unchanged. The comparison fails when a phase is both more than 25% and more than 250 ms slower. Recording a new entry is not proof that a regression has been fixed; review the changes before accepting it as the next reference.

## Correctness and release gates

\`npm run verify\` measures benchmark phases in explicit smoke mode. Smoke reports that no regression comparison ran, so correctness verification works without an archived baseline for the current operating system or runner.

CI and release workflows separately measure the previous reachable release and the current revision sequentially on the same runner and Node version, each built with its own locked dependencies. Before an initial release, the first parent is used. Comparable common phases use the same 25% and 250 ms thresholds; missing or incompatible measurements cannot pass. New or removed phases are reported as unavailable. Raw measurements and the comparison are retained as workflow artifacts. Release publication requires successful performance and cross-platform verification jobs.

## Measurement method

Each timing is a median: three samples in the first batch, then five in the subsequent batch. ${phaseLimitations}

The small fixture exercises individual analyzers. The monorepo fixture has a root workspace and 12 package workspaces. These synthetic measurements are not a promise of real-project scan speed. Run under similar load and record any relevant VM or machine changes. Source commits are recorded because the harness and analyzers can change too.

## GitHub-hosted runner reference

For public repositories, GitHub lists these standard runners (checked September 30, 2026):

| Runner label | CPU allocation | Memory | Architecture |
| --- | --- | --- | --- |
| \`ubuntu-latest\` | 4 CPUs | 16 GB | x64 |
| \`windows-latest\` | 4 CPUs | 16 GB | x64 |
| \`macos-latest\` | 3 CPUs (Apple M1) | 7 GB | arm64 |

Source: [GitHub-hosted runners reference](https://docs.github.com/en/actions/reference/runners/github-hosted-runners#standard-github-hosted-runners-for-public-repositories). Private-repository allocations can differ. This is reference information, not a reconstruction of the original run's unknown configuration.

`;
