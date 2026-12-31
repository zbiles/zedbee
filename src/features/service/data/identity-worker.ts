import { hasOnlyFields } from "../../../shared/is-record.js";
import { isMainThread, parentPort, workerData } from "node:worker_threads";
import {
  hashIdentityFiles,
  validateIdentityObservations,
} from "./file-hashes.js";
import { installedContentIdentityInWorker } from "./identity-content.js";
import { LIMITS } from "../../../shared/settings/limits.js";
import { ServiceUnavailableError } from "../../../core/platform/service-unavailable.js";

// Fixed installed metadata entry; installation paths are data, never code.
if (isMainThread || !parentPort) throw new Error("Metadata worker required");

if (
  hasOnlyFields(workerData, ["root", "tree"]) &&
  typeof workerData.root === "string" &&
  typeof workerData.tree === "string"
) {
  parentPort.postMessage(
    await installedContentIdentityInWorker(workerData.root, workerData.tree),
  );
  parentPort.close();
} else if (
  hasOnlyFields(workerData, ["files", "budget"]) &&
  Array.isArray(workerData.files) &&
  workerData.files.length <= LIMITS.service.installedFiles &&
  workerData.files.every((file: unknown) => typeof file === "string") &&
  workerData.budget instanceof SharedArrayBuffer &&
  workerData.budget.byteLength === 8
) {
  const { hashes, observed } = hashIdentityFiles(
    workerData.files,
    new BigInt64Array(workerData.budget),
  );
  parentPort.postMessage({ type: "hashed", hashes });
  parentPort.once("message", (value: unknown) => {
    if (!hasOnlyFields(value, ["type"]) || value.type !== "validate")
      throw new ServiceUnavailableError();
    validateIdentityObservations(observed);
    parentPort!.postMessage({ type: "validated" });
    parentPort!.close();
  });
} else throw new ServiceUnavailableError();
