import { defined } from "../../../shared/defined.js";
import semver from "semver";
import * as yarnLockfile from "@yarnpkg/lockfile";
import { isMap, isScalar } from "yaml";
import { inventoryError } from "./errors.js";
import {
  finalizeDependencyRecords,
  plainRecord,
  validateDependencyRecordCount,
  validateExactVersion,
  validateLockfileInput,
  splitLocator,
  validatePackageName,
} from "./normalize.js";
import { lineAt, lineStarts } from "../../../shared/line-starts.js";
import type { DependencyInventory, DependencyRecord } from "./types.js";
import { validateParsedStructure } from "./validate-structure.js";
import {
  parseYamlLockfileDocument,
  readYamlLockfileData,
} from "./yaml-document.js";

const parseYarnClassic =
  typeof yarnLockfile.parse === "function"
    ? yarnLockfile.parse
    : yarnLockfile.default.parse;

function locatorName(descriptor: string): string {
  const npmAlias = descriptor.indexOf("@npm:");
  if (npmAlias > 0) {
    const actual = descriptor.slice(npmAlias + 5);
    const delimiter = actual.lastIndexOf("@");
    return validatePackageName(
      delimiter > 0 ? actual.slice(0, delimiter) : actual,
    );
  }
  const locator = splitLocator(descriptor);
  if (locator === undefined) {
    throw inventoryError(
      "LOCKFILE_INVALID",
      "The Yarn lockfile contains an ambiguous descriptor.",
    );
  }
  return validatePackageName(locator.name);
}

function classicLineIndex(contents: string): ReadonlyMap<string, number> {
  const lines = contents.split(/\r?\n/u);
  const result = new Map<string, number>();
  lines.forEach((line, index) => {
    if (/^\s/u.test(line) || line.startsWith("#") || !line.endsWith(":"))
      return;
    const header = line.slice(0, -1);
    for (let selector of header.split(/,\s*/u)) {
      if (selector.startsWith('"') && selector.endsWith('"'))
        selector = selector.slice(1, -1);
      result.set(selector, index + 1);
    }
  });
  return result;
}

function parseClassic(
  contents: string,
  lockfilePath: string,
): DependencyInventory {
  let parsed;
  try {
    parsed = parseYarnClassic(contents, lockfilePath);
  } catch {
    throw inventoryError(
      "LOCKFILE_INVALID",
      "Zedbee could not parse the Yarn Classic lockfile.",
    );
  }
  if (parsed.type !== "success") {
    throw inventoryError(
      "LOCKFILE_INVALID",
      "The Yarn Classic lockfile contains merge conflicts.",
    );
  }
  validateParsedStructure(parsed.object, "Yarn Classic");
  const lines = classicLineIndex(contents);
  const records: DependencyRecord[] = [];
  for (const [descriptor, raw] of Object.entries(parsed.object)) {
    if (/^(?:file|link):/u.test(splitLocator(descriptor)?.rest ?? "")) continue;
    const entry = plainRecord(raw);
    const line = lines.get(descriptor);
    const name = locatorName(descriptor);
    records.push({
      name,
      version: validateExactVersion(entry.version),
      ecosystem: "npm",
      lockfilePath,
      ...defined({ line }),
      dependencyPath: Object.freeze([name]),
    });
    validateDependencyRecordCount(records.length);
  }
  return finalizeDependencyRecords(records);
}

/** Code that lives on this computer, which no advisory can describe. */
const LOCAL_RESOLUTION =
  /^(?:@[^/]+\/)?[^@]+@(?:workspace|link|portal|file|exec):/u;
/** A Git repository or a package file behind a web address. */
const REMOTE_RESOLUTION = /^((?:@[^/]+\/)?[^@]+)@(?:https?:|ssh:|git[:+@])/u;
/** The newest `yarn.lock` format Yarn 4 writes. */
const NEWEST_MODERN_VERSION = 10;

function modernNpmLocator(
  resolution: string,
  version: unknown,
): string | undefined {
  if (LOCAL_RESOLUTION.test(resolution)) return undefined;
  const remote = REMOTE_RESOLUTION.exec(resolution);
  if (remote !== null) return validatePackageName(remote[1]);
  const plain = /^((?:@[^/]+\/)?[^@]+)@npm:/u.exec(resolution);
  if (plain !== null) return validatePackageName(plain[1]);
  const patch = /^((?:@[^/]+\/)?[^@]+)@patch:([^#]+)#(.+)$/u.exec(resolution);
  if (patch !== null) {
    let underlying: string | undefined;
    try {
      underlying = decodeURIComponent(patch[2]!);
    } catch {}
    const source =
      underlying === undefined
        ? null
        : /^((?:@[^/]+\/)?[^@]+)@npm:(.+)$/u.exec(underlying);
    if (
      source !== null &&
      source[1] === patch[1] &&
      source[2] === version &&
      typeof version === "string" &&
      semver.valid(version) !== null
    )
      return validatePackageName(source[1]);
  }
  throw inventoryError(
    "LOCKFILE_INVALID",
    "The Yarn Modern lockfile contains an unsupported package resolution.",
  );
}

function parseModern(
  contents: string,
  lockfilePath: string,
): DependencyInventory {
  const document = parseYamlLockfileDocument(contents, "Yarn Modern");
  const rawData = readYamlLockfileData(document, "Yarn Modern");
  const data = plainRecord(rawData);
  const metadata = plainRecord(
    data.__metadata,
    "The Yarn Modern lockfile is missing metadata.",
  );
  if (
    typeof metadata.version !== "number" ||
    metadata.version < 4 ||
    metadata.version > NEWEST_MODERN_VERSION
  ) {
    throw inventoryError(
      "LOCKFILE_VERSION_UNSUPPORTED",
      "The Yarn Modern lockfile version is not supported by this Zedbee release.",
    );
  }
  const starts = lineStarts(contents);
  const root = document.contents;
  const offsets = new Map<string, number>();
  if (isMap(root)) {
    for (const pair of root.items) {
      if (!isScalar(pair.key) || pair.key.range == null) continue;
      const descriptor = pair.key.value;
      if (typeof descriptor === "string")
        offsets.set(descriptor, pair.key.range[0]);
    }
  }
  const records: DependencyRecord[] = [];
  for (const [descriptor, raw] of Object.entries(data)) {
    if (descriptor === "__metadata") continue;
    const entry = plainRecord(raw);
    const resolution = entry.resolution;
    if (typeof resolution !== "string") {
      throw inventoryError(
        "LOCKFILE_INVALID",
        "The Yarn Modern lockfile contains a package without a resolution.",
      );
    }
    const name = modernNpmLocator(resolution, entry.version);
    if (name === undefined) continue;
    const offset = offsets.get(descriptor);
    records.push({
      name,
      version: validateExactVersion(entry.version),
      ecosystem: "npm",
      lockfilePath,
      ...(offset === undefined ? {} : { line: lineAt(starts, offset) }),
      dependencyPath: Object.freeze([name]),
    });
    validateDependencyRecordCount(records.length);
  }
  return finalizeDependencyRecords(records);
}

export function parseYarnLockfile(
  contents: string,
  repositoryPath: string,
): DependencyInventory {
  const lockfilePath = validateLockfileInput(contents, repositoryPath);
  return /^#.*yarn lockfile v1/mu.test(contents)
    ? parseClassic(contents, lockfilePath)
    : parseModern(contents, lockfilePath);
}
