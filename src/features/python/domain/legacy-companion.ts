import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { LIMITS } from "../../../shared/settings/limits.js";
import { readRegularFile } from "../../../shared/read-regular-file.js";
import {
  currentRuntimeTarget,
  ruffBinaryName,
  type RuntimeTarget,
} from "./runtime-assets.js";
import {
  stageVerifiedRuntime,
  type PythonInstallation,
} from "./staged-runtime.js";

function resolveCompanion(projectRoot: string): string | undefined {
  const projectRequire = createRequire(
    join(projectRoot, "__zedbee_resolve__.js"),
  );
  const cliRequire = createRequire(import.meta.url);
  for (const resolve of [projectRequire, cliRequire]) {
    try {
      return resolve.resolve("zedbee-python/package.json");
    } catch {
      /* optional */
    }
  }
  return undefined;
}

async function declaresCompanion(projectRoot: string): Promise<boolean> {
  try {
    const manifest = JSON.parse(
      (
        await readRegularFile(
          join(projectRoot, "package.json"),
          LIMITS.files.manifestBytes,
        )
      ).toString("utf8"),
    ) as Record<string, unknown>;
    return ["dependencies", "devDependencies", "optionalDependencies"].some(
      (section) => {
        const deps = manifest[section];
        return (
          deps &&
          typeof deps === "object" &&
          Object.hasOwn(deps, "zedbee-python")
        );
      },
    );
  } catch {
    /* no project manifest */
    return false;
  }
}

/** Resolve inert package metadata only; never import or execute project code. */
export async function discoverCompanion(
  projectRoot: string,
): Promise<PythonInstallation> {
  const companion = resolveCompanion(projectRoot);
  if (!companion) {
    if (!(await declaresCompanion(projectRoot))) return { status: "absent" };
    return {
      status: "broken",
      reason:
        "The legacy Python runtime is unavailable. Run zedbee python install.",
    };
  }
  let target: RuntimeTarget;
  try {
    target = currentRuntimeTarget();
  } catch (error) {
    return {
      status: "broken",
      reason:
        error instanceof Error ? error.message : "Unsupported Python platform.",
    };
  }
  try {
    const manifest = createRequire(companion).resolve(
      `zedbee-python-${target.os}-${target.cpu}/package.json`,
    );
    return await stageVerifiedRuntime(
      target,
      join(dirname(manifest), ruffBinaryName(target)),
      join(dirname(companion), "parser.js"),
    );
  } catch {
    return {
      status: "broken",
      reason:
        "The legacy Python runtime is missing, unreadable, or failed its integrity check. Run zedbee python install.",
    };
  }
}
