import { SOURCE_NODE_OPTIONS } from "#src/core/platform/source-node-options.js";
import { hasOnlyFields } from "#src/shared/is-record.js";
import { type ChildProcess, spawn } from "node:child_process";
import { Environment } from "#src/shared/settings/environment.js";
import { lastingProcessOptions } from "#src/core/platform/lasting-process.js";
import { ServiceUnavailableError } from "#src/core/platform/service-unavailable.js";
import { LIMITS } from "#src/shared/settings/limits.js";
import type { ServiceIdentity } from "./identity.js";

type StartupResult = "ready" | "busy";
type CandidateLocation = Pick<ServiceIdentity, "key" | "entry" | "directory">;

/** One spawned service process, owned until it detaches or exits. */
class ServiceCandidate {
  readonly started: Promise<StartupResult>;
  private readonly child: ChildProcess;
  private readonly exited: Promise<void>;
  private witnessExit!: () => void;
  private resolve!: (result: StartupResult) => void;
  private reject!: (error: Error) => void;
  private timer: NodeJS.Timeout | undefined;
  private settling = false;
  private startupSent = false;
  private detaching = false;

  constructor(private readonly location: CandidateLocation) {
    const execArgv = location.entry.endsWith(".ts") ? SOURCE_NODE_OPTIONS : [];
    this.child = spawn(process.execPath, [...execArgv, location.entry], {
      // The service outlives its initiating checkout; cwd is not source authority.
      ...lastingProcessOptions(Environment.current.variables),
      stdio: ["ignore", "ignore", "ignore", "ipc"],
      detached: true,
      windowsHide: true,
    });
    this.started = new Promise((resolve, reject) => {
      this.resolve = resolve;
      this.reject = reject;
    });
    this.exited = new Promise((resolve) => {
      this.witnessExit = resolve;
    });
    this.child.once("error", () => {
      // A spawn error has no process whose exit could witness cleanup.
      if (this.child.pid === undefined) this.witnessExit();
      void this.fail();
    });
    this.child.once("exit", () => {
      this.witnessExit();
      void this.fail();
    });
    this.child.on("message", (value) => this.receive(value));
  }

  async start(
    pendingIdentity: Promise<ServiceIdentity>,
    concurrency: 1 | 2 | 4,
  ): Promise<void> {
    try {
      const identity = await pendingIdentity;
      if (this.settling) return;
      if (
        identity.key !== this.location.key ||
        identity.directory !== this.location.directory ||
        identity.entry !== this.location.entry
      ) {
        void this.fail();
        return;
      }
      // The caller's full identity is owned computation, not startup IPC.
      // Preserve the exchange bound only after that work and validation;
      // failure still awaits the candidate's cleanup and actual exit.
      this.timer = setTimeout(() => {
        void this.fail();
      }, LIMITS.service.startupMs);
      this.startupSent = true;
      this.child.send(
        {
          directory: identity.directory,
          identity: identity.content,
          concurrency,
        },
        (error) => {
          if (error) void this.fail();
        },
      );
    } catch {
      void this.fail();
    }
  }

  private receive(value: unknown): void {
    if (this.settling) return;
    if (!this.startupSent || this.detaching || !hasOnlyFields(value, ["type"]))
      void this.fail();
    else if (value.type === "ready") this.detach();
    else if (value.type === "busy") this.yieldToOwner();
    else void this.fail();
  }

  private detach(): void {
    this.detaching = true;
    try {
      this.child.send({ type: "detach" }, (error) => {
        if (error) {
          void this.fail();
          return;
        }
        if (this.settling) return;
        this.settle();
        this.child.unref();
        this.disconnect();
        this.resolve("ready");
      });
    } catch {
      void this.fail();
    }
  }

  private yieldToOwner(): void {
    this.settle();
    this.disconnect();
    void this.exited.then(() => {
      this.child.unref();
      this.resolve("busy");
    });
  }

  private async fail(): Promise<void> {
    if (this.settling) return;
    this.settle();
    this.disconnect();
    // A failed detach send may already have reached the child. SIGTERM keeps
    // its existing graceful cleanup path responsible even if it detached.
    if (this.detaching) this.child.kill("SIGTERM");
    await this.exited;
    this.child.unref();
    this.reject(new ServiceUnavailableError());
  }

  private settle(): void {
    this.settling = true;
    clearTimeout(this.timer);
  }

  private disconnect(): void {
    if (this.child.connected) this.child.disconnect();
  }
}

export async function startCandidate(
  location: CandidateLocation,
  pendingIdentity: Promise<ServiceIdentity>,
  concurrency: 1 | 2 | 4,
): Promise<StartupResult> {
  const candidate = new ServiceCandidate(location);
  void candidate.start(pendingIdentity, concurrency);
  return candidate.started;
}
