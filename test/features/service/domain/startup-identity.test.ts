import { expect, it, vi } from "vitest";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { ServiceState } from "../../../../src/features/service/domain/state.js";
import { deferred } from "../../../helpers/deferred.js";

it.each(["match", "mismatch", "disconnect-before-message"])(
  "owns the eager identity before startup and gates endpoints: %s",
  async (scenario) => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "zi-")));
    const state = new ServiceState(join(root, "s"));
    const identity = deferred<{ content: string }>(),
      locked = deferred(),
      replied = deferred<string>();
    let started = 0;
    let server:
      | Awaited<
          ReturnType<
            typeof import("../../../../src/features/service/domain/server.js").startServiceServer
          >
        >
      | undefined;
    let contender: (() => Promise<void>) | undefined;
    const handlers = new Map<string, (...args: any[]) => void>();
    const connected = Object.getOwnPropertyDescriptor(process, "connected");
    const exitCode = process.exitCode,
      originalOn = process.on,
      originalSend = process.send!;
    const on = vi.spyOn(process, "on").mockImplementation(((
      event: string,
      listener: (...args: any[]) => void,
    ) => {
      if (
        ["message", "disconnect", "SIGTERM", "SIGINT", "SIGHUP"].includes(event)
      ) {
        handlers.set(event, listener);
        return process;
      }
      return originalOn.call(process, event, listener);
    }) as typeof process.on);
    const send = vi.spyOn(process, "send").mockImplementation(((
      value: any,
      ...args: any[]
    ) => {
      if (["ready", "busy", "unavailable"].includes(value?.type)) {
        replied.resolve(value.type);
        return true;
      }
      return Reflect.apply(originalSend, process, [value, ...args]);
    }) as NonNullable<typeof process.send>);
    Object.defineProperty(process, "connected", {
      configurable: true,
      value: true,
    });
    vi.doMock("../../../../src/features/service/domain/identity.js", () => ({
      serviceIdentity: () => {
        started++;
        return identity.promise;
      },
    }));
    vi.doMock("../../../../src/features/service/domain/state.js", async () => {
      const actual = await vi.importActual<
        typeof import("../../../../src/features/service/domain/state.js")
      >("../../../../src/features/service/domain/state.js");
      return {
        ...actual,
        ServiceState: class extends actual.ServiceState {
          override async lock() {
            const release = await super.lock();
            locked.resolve();
            return release;
          }
        },
      };
    });
    vi.doMock("../../../../src/features/service/domain/server.js", async () => {
      const actual = await vi.importActual<
        typeof import("../../../../src/features/service/domain/server.js")
      >("../../../../src/features/service/domain/server.js");
      return {
        ...actual,
        startServiceServer: async (
          ...args: Parameters<typeof actual.startServiceServer>
        ) => (server = await actual.startServiceServer(...args)),
      };
    });
    try {
      vi.resetModules();
      await import("../../../../src/features/service/entry.js");
      expect(started).toBe(1);
      if (scenario === "disconnect-before-message") {
        handlers.get("disconnect")!();
        identity.reject(new Error("metadata read failed after caller loss"));
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(server).toBeUndefined();
        expect(await state.read()).toBeUndefined();
      } else {
        handlers.get("message")!({
          directory: state.directory,
          identity: "a".repeat(64),
          concurrency: 2,
        });
        await locked.promise;
        contender = await state.lock();
        expect(contender).toBeUndefined();
        expect(await state.read()).toBeUndefined();
        identity.resolve({
          content: (scenario === "match" ? "a" : "b").repeat(64),
        });
        expect(await replied.promise).toBe(
          scenario === "match" ? "ready" : "unavailable",
        );
        if (scenario === "match") {
          expect((await state.read())?.identity).toBe("a".repeat(64));
          handlers.get("disconnect")!();
          await server!.close();
        } else expect(await state.read()).toBeUndefined();
        contender = await state.lock();
        expect(contender).toBeDefined();
      }
    } finally {
      identity.resolve({ content: "a".repeat(64) });
      handlers.get("disconnect")?.();
      await server?.close();
      await contender?.();
      on.mockRestore();
      send.mockRestore();
      if (connected) Object.defineProperty(process, "connected", connected);
      else Reflect.deleteProperty(process, "connected");
      process.exitCode = exitCode;
      vi.doUnmock("../../../../src/features/service/domain/identity.js");
      vi.doUnmock("../../../../src/features/service/domain/state.js");
      vi.doUnmock("../../../../src/features/service/domain/server.js");
      vi.resetModules();
      await rm(root, { recursive: true });
    }
  },
);
