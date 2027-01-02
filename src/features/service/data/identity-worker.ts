import { isMainThread, parentPort, workerData } from "node:worker_threads";
import { ServiceUnavailableError } from "../../../core/platform/service-unavailable.js";
import { hasOnlyFields } from "../../../shared/is-record.js";
import { installationDigest } from "./installed-files.js";

// Fixed installed metadata entry; installation paths are data, never code.
if (isMainThread || !parentPort) throw new Error("Metadata worker required");

if (
  !hasOnlyFields(workerData, ["root", "tree"]) ||
  typeof workerData.root !== "string" ||
  typeof workerData.tree !== "string"
)
  throw new ServiceUnavailableError();
parentPort.postMessage(installationDigest(workerData.root, workerData.tree));
parentPort.close();
