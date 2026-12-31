import { hasOnlyFields } from "../../../shared/is-record.js";
import { Worker } from "node:worker_threads";
import { ServiceUnavailableError } from "../../../core/platform/service-unavailable.js";
import { SHA256_HEX } from "../../../shared/sha256.js";

/** The metadata worker entry: the .mjs shim under tsx, the built .js otherwise. */
export function identityWorkerEntry(): URL {
  const source = new URL(import.meta.url).pathname.endsWith(".ts");
  return new URL(
    source ? "./identity-source-worker.mjs" : "./identity-worker.js",
    import.meta.url,
  );
}

type HashingPhase = "hashing" | "hashed" | "validating" | "validated";

/** One worker's batch: hash every file, then recheck them all when told to. */
class FileHashWorker {
  readonly hashed: Promise<string[]>;
  readonly exited: Promise<void>;
  private readonly worker: Worker;
  private phase: HashingPhase = "hashing";
  private receiveHashes!: (hashes: string[]) => void;

  constructor(
    private readonly files: readonly string[],
    budget: SharedArrayBuffer,
    private readonly unavailable: (cause?: unknown) => void,
  ) {
    this.worker = new Worker(identityWorkerEntry(), {
      execArgv: [],
      workerData: { files, budget },
    });
    this.hashed = new Promise((resolve) => {
      this.receiveHashes = resolve;
    });
    this.exited = new Promise((resolve) => {
      this.worker.once("exit", (code) => {
        if (code !== 0 || this.phase !== "validated") unavailable();
        resolve();
      });
    });
    this.worker.once("error", unavailable);
    this.worker.on("message", (value: unknown) => this.receive(value));
  }

  validate(): void {
    this.phase = "validating";
    this.worker.postMessage({ type: "validate" });
  }

  terminate(): Promise<number> {
    return this.worker.terminate();
  }

  private receive(value: unknown): void {
    if (
      this.phase === "hashing" &&
      hasOnlyFields(value, ["type", "hashes"]) &&
      value.type === "hashed" &&
      Array.isArray(value.hashes) &&
      value.hashes.length === this.files.length &&
      value.hashes.every(
        (hash: unknown) => typeof hash === "string" && SHA256_HEX.test(hash),
      )
    ) {
      this.phase = "hashed";
      this.receiveHashes(value.hashes);
    } else if (
      this.phase === "validating" &&
      hasOnlyFields(value, ["type"]) &&
      value.type === "validated"
    ) {
      this.phase = "validated";
    } else this.unavailable();
  }
}

/** Own every file worker through both phases and its final exit. */
export async function hashFilesInWorkers(
  files: readonly string[],
  budget: SharedArrayBuffer,
): Promise<string[]> {
  const batches = Array.from(
    { length: Math.min(4, files.length) },
    () => [] as string[],
  );
  files.forEach((file, index) => batches[index % batches.length]!.push(file));
  const workers: FileHashWorker[] = [];
  let unavailable!: (cause?: unknown) => void;
  const failure = new Promise<never>((_resolve, reject) => {
    unavailable = (cause) => reject(new ServiceUnavailableError({ cause }));
  });
  // A worker can fail during creation of its siblings, before the first race.
  void failure.catch(() => {});
  try {
    for (const batch of batches)
      workers.push(new FileHashWorker(batch, budget, unavailable));
    const hashes = await Promise.race([
      Promise.all(workers.map((worker) => worker.hashed)),
      failure,
    ]);
    // No worker may validate its earlier files until every batch has finished.
    for (const worker of workers) worker.validate();
    await Promise.race([
      Promise.all(workers.map((worker) => worker.exited)),
      failure,
    ]);
    return files.map(
      (_file, index) =>
        hashes[index % batches.length]![Math.floor(index / batches.length)]!,
    );
  } finally {
    // On errors this stops every sibling; success is already naturally exited.
    // Settlement must include cleanup, never leave hashing in the background.
    await Promise.all(workers.map((worker) => worker.terminate()));
  }
}
