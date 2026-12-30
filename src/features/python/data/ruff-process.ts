import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import { childEnvironment } from "../../../shared/settings/child-environment.js";
import { LIMITS } from "../../../shared/settings/limits.js";
import { incompletePythonAnalysis } from "../contract/analysis-error.js";

export interface RuffOutput {
  readonly code: number;
  readonly out: string;
}

interface RuffProcessOptions {
  readonly executable: string;
  readonly args: string[];
  readonly cwd: string;
  readonly timeoutMs: number;
  readonly signal?: AbortSignal | undefined;
  readonly input?: string | undefined;
}

/** One Ruff child. It settles only on close, so its files are free to remove. */
class RuffProcess {
  readonly #child: ChildProcessWithoutNullStreams;
  readonly #decoder = new StringDecoder("utf8");
  readonly #timer: NodeJS.Timeout;
  readonly #abort = (): void =>
    this.#stop(new DOMException("Python analysis aborted", "AbortError"));
  #output = "";
  #size = 0;
  #done = false;
  #pendingError: unknown;

  constructor(
    private readonly options: RuffProcessOptions,
    private readonly settle: {
      resolve(output: RuffOutput): void;
      reject(error: unknown): void;
    },
  ) {
    this.#child = spawn(options.executable, options.args, {
      cwd: options.cwd,
      stdio: ["pipe", "pipe", "pipe"],
      env: childEnvironment({ home: options.cwd }),
    });
    this.#timer = setTimeout(
      () => this.#stop(incompletePythonAnalysis()),
      options.timeoutMs,
    );
    options.signal?.addEventListener("abort", this.#abort, { once: true });
    if (options.signal?.aborted) this.#abort();
    this.#listen();
    this.#child.stdin.end(options.input);
  }

  #listen(): void {
    this.#child.on("error", () => {
      this.#pendingError ??= incompletePythonAnalysis();
    });
    this.#child.stdout.on("data", (chunk: Buffer) => this.#read(chunk));
    this.#child.stderr.on("data", () => {});
    this.#child.on("close", (code) => this.#close(code));
    this.#child.stdin.on("error", () => {});
  }

  #read(chunk: Buffer): void {
    this.#size += chunk.length;
    if (this.#size > LIMITS.python.outputBytes)
      this.#stop(incompletePythonAnalysis());
    else this.#output += this.#decoder.write(chunk);
  }

  #stop(error: unknown): void {
    if (this.#pendingError !== undefined) return;
    this.#pendingError = error;
    this.#child.kill("SIGKILL");
  }

  #close(code: number | null): void {
    if (this.#done) return;
    this.#done = true;
    clearTimeout(this.#timer);
    this.options.signal?.removeEventListener("abort", this.#abort);
    const error =
      this.#pendingError ??
      (code === null ? incompletePythonAnalysis() : undefined);
    if (error) this.settle.reject(error);
    else
      this.settle.resolve({
        code: code!,
        out: this.#output + this.#decoder.end(),
      });
  }
}

export function runRuff(options: RuffProcessOptions): Promise<RuffOutput> {
  return new Promise((resolve, reject) => {
    if (options.signal?.aborted) {
      reject(new DOMException("Python analysis aborted", "AbortError"));
      return;
    }
    new RuffProcess(options, { resolve, reject });
  });
}
