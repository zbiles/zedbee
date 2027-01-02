import { isFileNotFound } from "../../../shared/path-errors.js";
import { sha256Hex } from "../../../shared/sha256.js";
import { LIMITS } from "../../../shared/settings/limits.js";
import {
  type Stats,
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
} from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { openSynchronousKernelFileLease } from "../../../core/platform/kernel-lease.js";
import { openWindowsStateLease } from "../../../core/platform/windows/pipe.js";
import {
  hasPrivateOwnership,
  writePrivateFileAtomically,
} from "./private-file.js";
import { z } from "zod";
import {
  telemetryV1EventSchema as telemetryEventSchema,
  type TelemetryV1Event as TelemetryEvent,
} from "../contract/schema.js";
import { withinTelemetryRetention } from "../contract/retention.js";

const stateSchema = z.strictObject({
  version: z.literal(1),
  enabled: z.boolean(),
  installation_id: z.string().uuid().optional(),
  notice_version: z.number().int().min(0).max(1),
  events: z.array(telemetryEventSchema).max(LIMITS.telemetry.queuedEvents),
});

type TelemetryState = z.infer<typeof stateSchema>;

const persistedSchema = z.strictObject({
  version: z.literal(2),
  state: stateSchema,
  acknowledged_legacy_optout: z
    .string()
    .regex(/^[a-f0-9]{64}$/u)
    .optional(),
});

type PersistedState = z.infer<typeof persistedSchema>;

function unavailable(): Error {
  return Object.assign(
    new Error(
      "Telemetry state is busy or unavailable; retry or set ZEDBEE_TELEMETRY_DISABLED=1",
    ),
    { code: "EBUSY" },
  );
}

function isBusy(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === "EBUSY";
}

/**
 * Another command holds the state for a few milliseconds while it saves. Giving
 * up at once would lose an event, or send one again that was already received.
 */
function whenFree<T>(action: () => T): T {
  const deadline = performance.now() + LIMITS.telemetry.busyMs;
  for (;;) {
    try {
      return action();
    } catch (error) {
      if (!isBusy(error) || performance.now() >= deadline) throw error;
      pause(LIMITS.telemetry.busyRetryMs);
    }
  }
}

const neverNotified = new Int32Array(new SharedArrayBuffer(4));

/** Events are saved synchronously, also while the process exits. */
function pause(milliseconds: number): void {
  Atomics.wait(neverNotified, 0, 0, milliseconds);
}

function isDamagedState(error: unknown): boolean {
  return error instanceof SyntaxError || error instanceof z.ZodError;
}

function owned(stat: Stats): void {
  if (!hasPrivateOwnership(stat))
    throw new Error("Unsafe telemetry permissions");
}

function readPrivate(
  path: string,
  maximum: number,
): { raw: string; fingerprint: string } | undefined {
  let fd: number;
  try {
    fd = openSync(
      path,
      constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0),
    );
  } catch (error) {
    if (isFileNotFound(error)) return undefined;
    throw error;
  }
  try {
    const stat = fstatSync(fd);
    owned(stat);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > maximum)
      throw new Error("Unsafe telemetry file");
    const raw = readFileSync(fd, "utf8");
    const after = fstatSync(fd);
    const current = lstatSync(path);
    if (
      after.dev !== stat.dev ||
      after.ino !== stat.ino ||
      after.size !== stat.size ||
      after.mtimeMs !== stat.mtimeMs ||
      after.ctimeMs !== stat.ctimeMs ||
      current.dev !== stat.dev ||
      current.ino !== stat.ino
    )
      throw unavailable();
    return {
      raw,
      fingerprint: sha256Hex(
        JSON.stringify([
          stat.dev,
          stat.ino,
          stat.size,
          stat.mtimeMs,
          stat.ctimeMs,
          raw,
        ]),
      ),
    };
  } finally {
    closeSync(fd);
  }
}

const NO_STATE = {
  persisted: undefined,
  legacyFingerprint: undefined,
  hasLegacy: false,
} as const;

export class TelemetryStore {
  constructor(readonly directory: string) {}
  private checkDirectory(create = false): boolean {
    if (create) mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    try {
      const stat = lstatSync(this.directory);
      owned(stat);
      if (!stat.isDirectory() || stat.isSymbolicLink())
        throw new Error("Unsafe telemetry directory");
      return true;
    } catch (error) {
      if (isFileNotFound(error)) return false;
      throw error;
    }
  }
  private snapshot(): {
    persisted: PersistedState | undefined;
    legacyFingerprint: string | undefined;
    /** Whether an older release left its own preferences here. */
    hasLegacy: boolean;
  } {
    if (!this.checkDirectory()) return NO_STATE;
    // Older wx/PID writers never touch this protocol's state, lease or outbox.
    // Their preference is read-only input; their recovery markers are never trusted.
    const legacyFile = readPrivate(join(this.directory, "state.json"), 300_000);
    const legacy =
      legacyFile === undefined
        ? undefined
        : stateSchema.parse(JSON.parse(legacyFile.raw));
    const current = readPrivate(join(this.directory, "state-v2.json"), 301_000);
    let persisted =
      current === undefined
        ? undefined
        : persistedSchema.parse(JSON.parse(current.raw));
    if (!persisted && legacy) {
      // Do not duplicate the old sender's outbox. Preserve its installation identity.
      persisted = { version: 2, state: { ...legacy, events: [] } };
    }
    if (
      persisted &&
      legacy?.enabled === false &&
      persisted.acknowledged_legacy_optout !== legacyFile?.fingerprint
    ) {
      persisted.state.enabled = false;
      persisted.state.events = [];
    }
    return {
      persisted,
      legacyFingerprint:
        legacy?.enabled === false ? legacyFile?.fingerprint : undefined,
      hasLegacy: legacy !== undefined,
    };
  }
  read(): TelemetryState | undefined {
    return whenFree(() => this.snapshot()).persisted?.state;
  }
  // Kernel ownership expires on process death. No retry, PID reclamation or unlink.
  lock(name: "state.lock" | "sender.lock" = "state.lock"): () => void {
    this.checkDirectory(true);
    const path = join(
      this.directory,
      name === "state.lock" ? "state-v2.lease" : "sender-v2.lease",
    );
    let lease;
    if (process.platform === "win32") {
      lease = openWindowsStateLease(path);
    } else {
      const fd = openSync(
        path,
        constants.O_CREAT |
          constants.O_RDWR |
          constants.O_NONBLOCK |
          (constants.O_NOFOLLOW ?? 0),
        0o600,
      );
      try {
        const stat = fstatSync(fd);
        owned(stat);
        if (!stat.isFile() || stat.nlink !== 1 || stat.size !== 0)
          throw new Error("Unsafe telemetry lease");
        const current = lstatSync(path);
        if (current.dev !== stat.dev || current.ino !== stat.ino)
          throw unavailable();
      } catch (error) {
        closeSync(fd);
        throw error;
      }
      lease = openSynchronousKernelFileLease(fd, unavailable);
    }
    try {
      if (!lease.acquire()) throw unavailable();
      this.checkDirectory();
    } catch (error) {
      lease.close();
      throw error;
    }
    return () => lease.close();
  }
  /** An opt-out replaces saved state that can no longer be understood. */
  private snapshotForChoice(
    choice: boolean | undefined,
  ): ReturnType<TelemetryStore["snapshot"]> {
    try {
      return this.snapshot();
    } catch (error) {
      if (choice === false && isDamagedState(error)) return NO_STATE;
      throw error;
    }
  }
  private update(
    change: (state: TelemetryState) => void,
    choice?: boolean,
  ): TelemetryState {
    const release = whenFree(() => this.lock());
    try {
      const snapshot = this.snapshotForChoice(choice);
      const persisted: PersistedState = snapshot.persisted ?? {
        version: 2,
        state: {
          version: 1,
          enabled: true,
          notice_version: 0,
          events: [],
        },
      };
      const state = persisted.state;
      if (choice === true && snapshot.legacyFingerprint !== undefined)
        persisted.acknowledged_legacy_optout = snapshot.legacyFingerprint;
      change(state);
      stateSchema.parse(state);
      writePrivateFileAtomically(
        this.directory,
        join(this.directory, "state-v2.json"),
        JSON.stringify(persisted),
      );
      return state;
    } finally {
      release();
    }
  }
  initialize(): TelemetryState {
    const { persisted, hasLegacy } = whenFree(() => this.snapshot());
    const saved = persisted?.state;
    // The older release may change its file at any time, so ours has to be saved.
    if (!hasLegacy && saved?.installation_id !== undefined) return saved;
    return this.update((state) => {
      if (!state.enabled) return;
      // Retained for compatibility with existing on-disk state, not a UI notice.
      state.notice_version = 1;
      state.installation_id ??= randomUUID();
    });
  }
  setEnabled(enabled: boolean): void {
    this.update((state) => {
      state.enabled = enabled;
      if (!enabled) state.events = [];
    }, enabled);
  }
  enqueue(input: unknown): void {
    const event = telemetryEventSchema.parse(input);
    if (event.environment === "ci")
      throw new Error("CI events cannot be persisted");
    this.update((state) => {
      if (!state.enabled) return;
      state.events = [...state.events, event]
        .filter((e) => withinTelemetryRetention(e.timestamp))
        .slice(-LIMITS.telemetry.queuedEvents);
      while (
        Buffer.byteLength(JSON.stringify(state.events)) >
        LIMITS.telemetry.queueBytes
      )
        state.events.shift();
    });
  }
  pending(): TelemetryEvent[] {
    const state = this.read();
    return state?.enabled
      ? state.events.filter((e) => withinTelemetryRetention(e.timestamp))
      : [];
  }
  acknowledge(ids: readonly string[]): void {
    const accepted = new Set(ids);
    this.update((state) => {
      state.events = state.events.filter((e) => !accepted.has(e.event_id));
    });
  }
}
