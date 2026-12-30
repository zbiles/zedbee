import { LIMITS } from "../../../shared/settings/limits.js";
import { ServiceUnavailableError } from "../service-unavailable.js";
import type { WindowsNative } from "./native.js";
import type { WindowsSecurity } from "./security.js";

export interface JobWitness {
  close(): void;
  stop(): Promise<void>;
}

/** Proves that a job's whole process tree ended, then closes its handle. */
function jobWitness(
  { koffi, terminateJob, accounting, queryJob }: WindowsNative,
  handle: unknown,
  closeHandle: () => void,
): JobWitness {
  let closed = false;
  const close = () => {
    if (!closed) {
      closeHandle();
      closed = true;
    }
  };
  return {
    close,
    async stop() {
      if (closed) return;
      if (!terminateJob(handle, 0x5a454442))
        throw new ServiceUnavailableError();
      const state = Buffer.alloc(koffi.sizeof(accounting));
      while (true) {
        if (!queryJob(handle, 1, state, state.length, null))
          throw new ServiceUnavailableError();
        if (
          state.readUInt32LE(koffi.offsetof(accounting, "activeProcesses")) ===
          0
        )
          break;
        await new Promise((resolve) =>
          setTimeout(resolve, LIMITS.processes.pollMs),
        );
      }
      close();
    },
  };
}

export function createJobOperations(
  native: WindowsNative,
  security: WindowsSecurity,
) {
  const { errorCode, createJob, openJob } = native;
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
  function openWindowsJobWitness(name: string): JobWitness {
    jobName(name);
    const handle = openJob(0x20000 | 4 | 8, 0, name);
    if (!handle) fail();
    try {
      verify(handle, 6);
    } catch (error) {
      checkedClose(handle);
      throw error;
    }
    return jobWitness(native, handle, () => checkedClose(handle));
  }
  return { createOwnedWindowsJobHandle, openWindowsJobWitness };
}
