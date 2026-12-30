import { LIMITS } from "../settings/limits.js";
import { ServiceUnavailableError } from "./service-unavailable.js";
import type { WindowsNative } from "./windows-native.js";
import type { WindowsSecurity } from "./windows-security.js";

export function createJobOperations(
  native: WindowsNative,
  security: WindowsSecurity,
) {
  const {
    koffi,
    errorCode,
    createJob,
    openJob,
    terminateJob,
    accounting,
    queryJob,
  } = native;
  const { securityAttributes, checkedClose, withDescriptor, verify } = security;
  // Annotated so the compiler narrows after each call that never returns.
  const fail: () => never = security.fail;
  function jobName(name: string): void {
    if (!/^Local\\zedbee-[a-f0-9]{64}$/u.test(name))
      throw new ServiceUnavailableError();
  }
  function createOwnedWindowsJobHandle(name: string): unknown {
    jobName(name);
    return withDescriptor((descriptor) => {
      const bytes = securityAttributes(descriptor);
      const handle = createJob(bytes, name);
      if (!handle) fail();
      try {
        if (errorCode() === 183) throw new ServiceUnavailableError();
        verify(handle, 6);
        return handle;
      } catch (error) {
        checkedClose(handle);
        throw error;
      }
    }, "job");
  }
  function openWindowsJobWitness(name: string): {
    close(): void;
    stop(): Promise<void>;
  } {
    jobName(name);
    const handle = openJob(0x20000 | 4 | 8, 0, name);
    if (!handle) fail();
    try {
      verify(handle, 6);
    } catch (error) {
      checkedClose(handle);
      throw error;
    }
    let closed = false;
    const finish = () => {
      if (!closed) {
        checkedClose(handle);
        closed = true;
      }
    };
    return {
      close: finish,
      async stop() {
        if (closed) return;
        if (!terminateJob(handle, 0x5a454442))
          throw new ServiceUnavailableError();
        const state = Buffer.alloc(koffi.sizeof(accounting));
        while (true) {
          if (!queryJob(handle, 1, state, state.length, null))
            throw new ServiceUnavailableError();
          if (
            state.readUInt32LE(
              koffi.offsetof(accounting, "activeProcesses"),
            ) === 0
          )
            break;
          await new Promise((resolve) =>
            setTimeout(resolve, LIMITS.processes.pollMs),
          );
        }
        finish();
      },
    };
  }
  return { createOwnedWindowsJobHandle, openWindowsJobWitness };
}
