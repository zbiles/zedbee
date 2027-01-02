import { readFile, realpath } from "node:fs/promises";
import { resolve } from "node:path";
import {
  HOOKS_OUTPUT,
  HOOKS_PLUGIN,
  HOOKS_VERSION,
} from "../build/managed-react-hooks.mjs";
import { compareText } from "../shared/compare-text.mjs";
import { isContainedPath } from "../shared/contained-path.mjs";
import { licenseObligations } from "./license-policy.mjs";
import {
  obligationKey,
  readReviewedObligations,
  readReviewedOverrides,
} from "./reviewed-metadata.mjs";

function packageLabel({ name, version }) {
  return `${name ?? "unknown"}@${version ?? "unknown"}`;
}

async function readContainedText(root, relativePath) {
  if (
    typeof relativePath !== "string" ||
    relativePath.includes("\\") ||
    relativePath.startsWith("/") ||
    relativePath.split("/").includes("..")
  ) {
    throw new Error(
      `unsafe reviewed license text path: ${String(relativePath)}`,
    );
  }
  const resolvedPath = await realpath(
    resolve(root, ...relativePath.split("/")),
  );
  if (!isContainedPath(root, resolvedPath))
    throw new Error(`unsafe reviewed license text path: ${relativePath}`);
  return (await readFile(resolvedPath, "utf8"))
    .replaceAll("\r\n", "\n")
    .replace(/[\t ]+$/gmu, "");
}

/** The package's own legal texts, or the reviewed text when it ships none. */
async function legalTextsFor(root, packageMetadata, overrides) {
  const legalTexts = [];
  for (const legalFile of packageMetadata.legalFiles) {
    legalTexts.push({
      label: legalFile,
      text: await readContainedText(root, legalFile),
    });
  }
  if (legalTexts.length > 0) return { legalTexts, override: undefined };
  const override = overrides.find(
    (candidate) =>
      candidate.name === packageMetadata.name &&
      candidate.version === packageMetadata.version &&
      candidate.license === packageMetadata.license,
  );
  if (override === undefined) {
    throw new Error(
      `missing license or notice text for ${packageLabel(packageMetadata)}`,
    );
  }
  legalTexts.push({
    label: override.textFile,
    text: await readContainedText(root, override.textFile),
  });
  return { legalTexts, override };
}

function obligationsFor(packageMetadata, reviewed) {
  return licenseObligations(packageMetadata.license).map((license) => {
    const obligation = reviewed.find(
      (candidate) =>
        candidate.name === packageMetadata.name &&
        candidate.version === packageMetadata.version &&
        candidate.license === license,
    );
    if (obligation === undefined) {
      throw new Error(
        `missing reviewed obligation metadata for ${packageMetadata.name}@${packageMetadata.version} (${license})`,
      );
    }
    return obligation;
  });
}

function modifiedDistributionLines({ name, version }) {
  if (name !== HOOKS_PLUGIN || version !== HOOKS_VERSION) return [];
  return [
    `Modified distribution: Swarm also ships a checksum-verified private copy correcting effect state-update timing analysis; original MIT copyright and license are retained in ${HOOKS_OUTPUT}/LICENSE.`,
    `Patch provenance: ${HOOKS_OUTPUT}/provenance.json (effect-timing-v1).`,
  ];
}

function renderSection({ packageMetadata, legalTexts, override, obligations }) {
  const header = [
    `## ${packageLabel(packageMetadata)}`,
    "",
    `License: ${packageMetadata.license ?? "unknown"}`,
    ...modifiedDistributionLines(packageMetadata),
    ...obligations.flatMap((obligation) => [
      `Source: ${obligation.sourceUrl}`,
      `Attribution: ${obligation.attribution}`,
      `Changes: ${obligation.changes}`,
      `Compliance notice: ${obligation.notice}`,
    ]),
    ...(override === undefined
      ? []
      : [
          `Reviewed override source: ${override.sourceUrl}`,
          `Reviewed override text: ${override.textFile}`,
        ]),
  ];
  const texts = legalTexts.flatMap(({ label, text }) => [
    "",
    `### ${label}`,
    "",
    text.replace(/\n+$/u, ""),
  ]);
  return [...header, ...texts].join("\n");
}

function assertNoStaleObligations(reviewed, usedKeys) {
  const stale = reviewed.filter(
    (obligation) => !usedKeys.has(obligationKey(obligation)),
  );
  if (stale.length > 0) {
    throw new Error(
      `stale reviewed obligation metadata: ${stale
        .map(({ name, version, license }) => `${name}@${version} (${license})`)
        .sort(compareText)
        .join(", ")}`,
    );
  }
}

/** Render the notices file for every package in a production inventory. */
export async function renderThirdPartyNotices(root, inventory) {
  const overrides = await readReviewedOverrides(root);
  const reviewed = await readReviewedObligations(root);
  const sections = [];
  const usedKeys = new Set();
  for (const packageMetadata of inventory.packages) {
    const legal = await legalTextsFor(root, packageMetadata, overrides);
    const obligations = obligationsFor(packageMetadata, reviewed);
    for (const obligation of obligations)
      usedKeys.add(obligationKey(obligation));
    sections.push(renderSection({ packageMetadata, ...legal, obligations }));
  }
  assertNoStaleObligations(reviewed, usedKeys);
  sections.sort(compareText);
  return [
    "# Third-Party Notices",
    "",
    "This file is generated deterministically from production dependency license and notice texts.",
    "",
    ...sections.flatMap((section, index) =>
      index === 0 ? [section] : ["---", "", section],
    ),
    "",
  ].join("\n");
}
