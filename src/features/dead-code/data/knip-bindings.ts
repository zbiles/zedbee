import nodeFs from "node:fs";
import nodePromises from "node:fs/promises";
import { createRequire, registerHooks } from "node:module";
import { dirname, posix } from "node:path";
import { pathToFileURL } from "node:url";
import type * as OxcParser from "oxc-parser";
import type { CapturedDependencies } from "../../../core/checks/cache/captured-dependencies.js";
import { managedKnipEntry } from "../../../core/checks/contract/managed-knip.js";
import { createPackageMetadataReader } from "./package-metadata.js";

const globals = globalThis as unknown as Record<string, unknown>;

interface KnipBindings {
  readonly fs: typeof nodeFs;
  readonly capture: CapturedDependencies;
  /** The captured `oxc-resolver` module. */
  readonly resolver: unknown;
  readonly parser: typeof OxcParser;
}

function publishBindings({
  fs,
  capture,
  resolver,
  parser,
}: KnipBindings): void {
  globals.__zedbeeKnipFs = fs;
  globals.__zedbeeKnipPromises = fs.promises;
  globals.__zedbeeKnipResolver = resolver;
  globals.__zedbeeKnipParser = parser;
  globals.__zedbeeKnipPath = posix;
  globals.__zedbeeKnipPackageMetadata = createPackageMetadataReader(capture);
}

export function clearKnipBindings(): void {
  delete globals.__zedbeeKnipFs;
  delete globals.__zedbeeKnipPromises;
  delete globals.__zedbeeKnipPackageMetadata;
  delete globals.__zedbeeKnipResolver;
  delete globals.__zedbeeKnipParser;
  delete globals.__zedbeeKnipPath;
}

function reexport(name: string, keys: string[]): string {
  return `module.exports=globalThis.${name}; ${keys
    .filter((key) => /^[A-Za-z_$][\w$]*$/u.test(key))
    .map((key) => `exports.${key}=module.exports.${key};`)
    .join("\n")}`;
}

// Node 22 also loads these bindings through CommonJS (jiti). A synthetic
// .cjs file URL gives both require and ESM imports the captured bindings.
function shimUrl(name: string): string {
  return new URL(`./.${name.replaceAll(":", "-")}.cjs`, import.meta.url).href;
}

function shimSources(
  parser: typeof OxcParser,
): Readonly<Record<string, string>> {
  const sources: Record<string, string> = {
    "zedbee-knip:package-metadata":
      "exports._require = globalThis.__zedbeeKnipPackageMetadata;",
    "zedbee-knip:fs": reexport("__zedbeeKnipFs", Object.keys(nodeFs)),
    "zedbee-knip:promises": reexport(
      "__zedbeeKnipPromises",
      Object.keys(nodePromises),
    ),
    "zedbee-knip:resolver": reexport("__zedbeeKnipResolver", [
      "ResolverFactory",
    ]),
    "zedbee-knip:parser": reexport("__zedbeeKnipParser", Object.keys(parser)),
    "zedbee-knip:path": reexport("__zedbeeKnipPath", Object.keys(posix)),
  };
  return Object.fromEntries(
    Object.entries(sources).map(([name, value]) => [shimUrl(name), value]),
  );
}

const REPLACEMENTS = new Map([
  ["fs", "zedbee-knip:fs"],
  ["node:fs", "zedbee-knip:fs"],
  ["fs/promises", "zedbee-knip:promises"],
  ["node:fs/promises", "zedbee-knip:promises"],
  ["oxc-resolver", "zedbee-knip:resolver"],
  ["oxc-parser", "zedbee-knip:parser"],
]);

// These snapshot crawlers otherwise resolve /snapshot against the host's
// current drive on Windows. Only their own path imports use virtual POSIX
// semantics; trusted module loading and host capture retain native paths.
function virtualPathOwners(): readonly string[] {
  const knipRequire = createRequire(managedKnipEntry);
  const globRequire = createRequire(knipRequire.resolve("tinyglobby"));
  return [knipRequire.resolve("tinyglobby"), globRequire.resolve("fdir")].map(
    (entry) => pathToFileURL(`${dirname(entry)}/`).href,
  );
}

/** Make Knip's filesystem and resolver imports load the captured bindings. */
export function installKnipBindings(
  bindings: KnipBindings,
): ReturnType<typeof registerHooks> {
  publishBindings(bindings);
  const manifestOwner = new URL("./manifest/helpers.js", managedKnipEntry).href;
  const pathOwners = virtualPathOwners();
  const sources = shimSources(bindings.parser);
  const shimFor = (
    specifier: string,
    parentURL: string | undefined,
  ): string | undefined => {
    if (parentURL === manifestOwner && specifier === "../util/require.js")
      return "zedbee-knip:package-metadata";
    if (
      (specifier === "path" || specifier === "node:path") &&
      pathOwners.some((owner) => parentURL?.startsWith(owner))
    )
      return "zedbee-knip:path";
    return REPLACEMENTS.get(specifier);
  };
  return registerHooks({
    resolve(specifier, context, next) {
      const shim = shimFor(specifier, context.parentURL);
      return shim === undefined
        ? next(specifier, context)
        : { url: shimUrl(shim), shortCircuit: true };
    },
    load(url, context, next) {
      const source = sources[url];
      return source === undefined
        ? next(url, context)
        : { format: "commonjs", source, shortCircuit: true };
    },
  });
}
