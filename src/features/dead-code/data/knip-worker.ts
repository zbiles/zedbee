import { createRequire } from "node:module";
import { dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parentPort, workerData } from "node:worker_threads";
import type * as OxcParser from "oxc-parser";
import { withAnalysisSourceCapture } from "../../../core/files/source-capture.js";
import { importAnalysisSourceCapture } from "../../../core/files/source-transport.js";
import { LIMITS } from "../../../shared/settings/limits.js";
import { createKnipFilesystem, INERT_TSCONFIG } from "./captured-filesystem.js";
import type { KnipJob } from "./executor.js";
import { clearKnipBindings, installKnipBindings } from "./knip-bindings.js";
import { parserAcceptingJsx } from "./knip-parser.js";
import { followIgnoredFolders } from "./knip-reach.js";
import { reportFor } from "./knip-report.js";
import { managedKnipEntry } from "../../../core/checks/contract/managed-knip.js";
import { MANAGED_CONFIG, VIRTUAL_ROOT } from "./virtual-snapshot.js";
import { loadCapturedResolver } from "./wasi.js";

const require = createRequire(import.meta.url);

/** Load Knip through the installed bindings and analyze the virtual snapshot. */
async function analyze(workspace: string) {
  const entry = fileURLToPath(managedKnipEntry);
  const { main } = await import(pathToFileURL(entry).href);
  const { createOptions } = await import(
    pathToFileURL(`${dirname(entry)}/util/create-options.js`).href
  );
  const options = await createOptions({
    cwd: VIRTUAL_ROOT,
    gitignore: false,
    isShowProgress: false,
    isFix: false,
    args: {
      config: MANAGED_CONFIG,
      workspace,
      tsConfig: INERT_TSCONFIG,
      "no-progress": true,
      "no-config-hints": true,
      "no-tag-hints": true,
      "no-gitignore": true,
    },
  });
  return main(options);
}

async function run(job: KnipJob) {
  const view = await createKnipFilesystem(
    job.context,
    job.snapshotRoot,
    job.config,
  );
  let resolver: ReturnType<typeof loadCapturedResolver> | undefined;
  let hooks: ReturnType<typeof installKnipBindings> | undefined;
  try {
    // Fixed trusted native parser takes source strings; load its binding before
    // filesystem substitution. User configuration/plugins are always disabled.
    const parser: typeof OxcParser = await import(
      pathToFileURL(require.resolve("oxc-parser")).href
    );
    resolver = loadCapturedResolver(view.fs);
    hooks = installKnipBindings({
      fs: view.fs,
      capture: view.capture,
      resolver: resolver.binding,
      parser: parserAcceptingJsx(parser),
    });
    await followIgnoredFolders();
    const result = await analyze(job.workspace);
    view.assertComplete();
    const report = reportFor(result, (path) =>
      view.fs.readFileSync(path, "utf8"),
    );
    if (Buffer.byteLength(JSON.stringify(report)) > LIMITS.deadCode.reportBytes)
      throw new RangeError("Knip output capacity");
    return { report, dependencyInputs: view.capture.manifest() };
  } finally {
    hooks?.deregister();
    resolver?.close();
    view.close();
    clearKnipBindings();
  }
}

if (parentPort !== null) {
  const job = workerData as KnipJob;
  let source;
  try {
    source =
      job.sourceCapture === undefined
        ? undefined
        : importAnalysisSourceCapture(job.sourceCapture);
    const result =
      source === undefined
        ? await run(job)
        : await withAnalysisSourceCapture(source, () => run(job));
    parentPort.postMessage({ type: "result", ...result });
  } catch {
    // Never send source-bearing engine errors across the worker boundary.
    parentPort.postMessage({ type: "error" });
  } finally {
    await source?.close();
    parentPort.close();
  }
}
