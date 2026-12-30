import { existsSync } from "node:fs";
import { readFile, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  generateManagedHooks,
  HOOKS_PATCH_INPUTS,
} from "../build/managed-react-hooks.mjs";
import { evaluateLicense } from "./license-policy.mjs";
import { buildProductionInventory } from "./production-inventory.mjs";
import { renderThirdPartyNotices } from "./third-party-notices.mjs";

export const NOTICES_FILE = "THIRD_PARTY_NOTICES.md";

export async function generateThirdPartyNotices(root) {
  const canonicalRoot = await realpath(root);
  const inventory = await buildProductionInventory(canonicalRoot);
  return renderThirdPartyNotices(canonicalRoot, inventory);
}

async function buildProductionLicenseArtifacts(root) {
  const canonicalRoot = await realpath(root);
  const inventory = await buildProductionInventory(canonicalRoot);
  const notices = await renderThirdPartyNotices(canonicalRoot, inventory);
  const denied = inventory.packages.flatMap((packageMetadata) => {
    const result = evaluateLicense(packageMetadata.license ?? undefined);
    return result.allowed ? [] : [{ packageMetadata, reason: result.reason }];
  });
  return { inventory, notices, denied };
}

async function readCommittedNotices(root) {
  try {
    return await readFile(join(root, NOTICES_FILE));
  } catch (error) {
    throw new Error(
      `missing or unreadable release safety artifact: ${NOTICES_FILE}`,
      { cause: error },
    );
  }
}

export async function checkProductionLicenses(root) {
  // The modified MIT plugin retains its original license; its generated
  // provenance verifies the explicit copied runtime license and pinned source.
  if (existsSync(join(root, HOOKS_PATCH_INPUTS)))
    generateManagedHooks(root, false);
  const artifacts = await buildProductionLicenseArtifacts(root);
  if (artifacts.denied.length > 0) return artifacts;
  const committed = await readCommittedNotices(root);
  if (!committed.equals(Buffer.from(artifacts.notices, "utf8"))) {
    throw new Error(
      `stale release safety artifact: ${NOTICES_FILE}; run npm run licenses:generate`,
    );
  }
  return artifacts;
}

export async function generateProductionLicenseArtifacts(root) {
  const artifacts = await buildProductionLicenseArtifacts(root);
  if (artifacts.denied.length === 0)
    await writeFile(join(root, NOTICES_FILE), artifacts.notices);
  return artifacts;
}

/** Print the packages a license run refused, and fail the command. */
export function reportLicenseDenials(heading, denied) {
  process.stderr.write(`${heading}\n`);
  for (const { packageMetadata, reason } of denied)
    process.stderr.write(
      `- ${packageMetadata.name ?? "unknown"}@${packageMetadata.version ?? "unknown"}: ${reason}\n` +
        `  path: ${packageMetadata.dependencyPath.join(" > ")}\n`,
    );
  process.exitCode = 1;
}
