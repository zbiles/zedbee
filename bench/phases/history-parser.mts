import { loadModule } from "../support/load-module.mjs";
import type {
  Baselines,
  BenchmarkRun,
  FixtureTimings,
  Measurement,
} from "./benchmark-types.mjs";

import type * as Format from "./history-format.mjs";

const { phaseLabels } = await loadModule<typeof Format>(
  import.meta.url,
  "./history-format.mts",
);

function parseEnvironmentTable(section: string): Record<string, string> {
  const details: Record<string, string> = Object.create(null);
  const environment = section
    .split("### Measurement environment\n")[1]
    ?.split("### Results\n")[0];
  if (!environment)
    throw new Error("Invalid benchmark history: missing environment table");
  for (const line of environment.split(/\r?\n/)) {
    if (!line.trim().startsWith("|")) continue;
    const cells = line
      .trim()
      .split(/(?<!\\)\|/)
      .slice(1, -1)
      .map((value) => value.trim());
    if (cells.length !== 2)
      throw new Error("Invalid benchmark history: malformed environment row");
    const [key, value] = cells as [string, string];
    if (key === "Detail" || /^:?-+:?$/.test(key)) continue;
    if (Object.hasOwn(details, key))
      throw new Error(
        "Invalid benchmark history: duplicate environment detail",
      );
    details[key] = value;
  }
  return details;
}

export function parseBenchmarkHistory(markdown: string): BenchmarkRun[] {
  const sections = markdown
    .replaceAll("\r\n", "\n")
    .split(/^## Run: /m)
    .slice(1);
  if (!sections.length)
    throw new Error("Invalid benchmark history: no recorded runs");
  const titles = new Set<string>();
  return sections.map((section) => {
    const title = section.slice(0, section.indexOf("\n")).trim();
    if (!title || titles.has(title))
      throw new Error(
        "Invalid benchmark history: duplicate or missing run title",
      );
    titles.add(title);
    const details = parseEnvironmentTable(section);
    const { fixtures } = parseBaselineReport(
      section
        .replace(/^#### /gm, "### ")
        .replace(/^### Results\r?$/m, "## Results")
        .replace(
          /^### Change from previous matching environment\r?$/m,
          "## Changes",
        ),
    );
    return { title, details, fixtures };
  });
}

function invalid(detail: string): never {
  throw new Error(`Invalid benchmark baseline: ${detail}`);
}

function isTableHeading(line: string): boolean {
  return (
    /^\|\s*Phase\s*\|\s*First batch \(ms\)\s*\|\s*Subsequent batch \(ms\)\s*\|$/.test(
      line,
    ) || /^\|(?:\s*:?-{3,}:?\s*\|){3}$/.test(line)
  );
}

function parseTimingRow(line: string): [string, Measurement] {
  const row =
    /^\|\s*([^|]+?)\s*\|\s*([0-9]+(?:\.[0-9]+)?)\s*\|\s*([0-9]+(?:\.[0-9]+)?)\s*\|$/.exec(
      line,
    );
  if (!row) return invalid(`malformed timing row: ${line}`);
  const [, label, cold, warm] = row;
  const name = Object.entries(phaseLabels).find(
    ([, value]) => value === label,
  )?.[0];
  if (!name) return invalid(`unknown phase label: ${label}`);
  const coldMs = Number(cold);
  const warmMs = Number(warm);
  if (!Number.isFinite(coldMs) || !Number.isFinite(warmMs))
    invalid("non-finite timing");
  return [name, { coldMs, warmMs }];
}

export function parseBaselineReport(
  markdown: string,
): Pick<Baselines, "fixtures"> {
  const fixtures: FixtureTimings = Object.create(null);
  let phases: FixtureTimings[string] | undefined;
  const lines = markdown.split(/\r?\n/).map((line) => line.trim());
  const start = lines.indexOf("## Results");
  for (const line of start < 0 ? [] : lines.slice(start + 1)) {
    if (line.startsWith("## ")) break;
    const fixture = /^### ([a-zA-Z0-9-]+) fixture$/.exec(line)?.[1];
    if (fixture) {
      if (Object.hasOwn(fixtures, fixture))
        invalid(`duplicate fixture ${fixture}`);
      phases = Object.create(null) as FixtureTimings[string];
      fixtures[fixture] = phases;
      continue;
    }
    if (!phases || !line || isTableHeading(line)) continue;
    const [name, measurement] = parseTimingRow(line);
    if (Object.hasOwn(phases, name)) invalid(`duplicate phase ${name}`);
    phases[name] = measurement;
  }
  if (Object.keys(fixtures).length === 0) invalid("no fixture tables found");
  for (const [fixture, timings] of Object.entries(fixtures)) {
    if (Object.keys(timings).length === 0) invalid(`empty fixture ${fixture}`);
  }
  return { fixtures };
}
