import { createRequire } from "node:module";
import { ServiceUnavailableError } from "../service-unavailable.js";
import { createJobOperations } from "./jobs.js";
import { declareWindowsNative, type WindowsNative } from "./native.js";
import { createPathOperations, createStateLeaseOperation } from "./paths.js";
import { createWindowsSecurity, type WindowsSecurity } from "./security.js";

const require = createRequire(import.meta.url);
function createPipeOperation(native: WindowsNative, security: WindowsSecurity) {
  const { open, setSecurity } = native;
  const { validHandle, checkedClose, withDescriptor, verify } = security;
  // Annotated so the compiler narrows after each call that never returns.
  const fail: () => never = security.fail;
  /** No Node private handle fields: open only the controlled local pipe endpoint. */
  function restrictWindowsPipe(endpoint: string): void {
    if (!/^\\\\\.\\pipe\\zedbee-[a-f0-9]{64}$/u.test(endpoint))
      throw new ServiceUnavailableError();
    const handle = open(
      endpoint,
      0x20000 | 0x40000 | 0x80000,
      0,
      null,
      3,
      0,
      null,
    );
    if (!validHandle(handle)) fail();
    try {
      withDescriptor((_descriptor, acl, owner) => {
        if (
          setSecurity(handle, 6, 1 | 4 | 0x80000000, owner, null, acl, null) !==
          0
        )
          throw new ServiceUnavailableError();
      }, "pipe");
      verify(handle, 6, true);
    } finally {
      checkedClose(handle);
    }
  }
  return restrictWindowsPipe;
}
function loadBindings() {
  const koffi = require("koffi") as typeof import("koffi").default;
  const native = declareWindowsNative(koffi);
  const security = createWindowsSecurity(native);
  return {
    ...createPathOperations(native, security),
    openWindowsStateLease: createStateLeaseOperation(native, security),
    restrictWindowsPipe: createPipeOperation(native, security),
    ...createJobOperations(native, security),
  };
}
type WindowsBindings = ReturnType<typeof loadBindings>;
let cached: WindowsBindings | undefined;

/** Loads the native library on the first call, so importing this costs nothing. */
function onFirstCall<Name extends keyof WindowsBindings>(
  name: Name,
): WindowsBindings[Name] {
  const call = (...args: readonly unknown[]): unknown => {
    cached ??= loadBindings();
    const operation = cached[name] as (...args: readonly unknown[]) => unknown;
    return operation(...args);
  };
  return call as WindowsBindings[Name];
}

export const verifyWindowsPath = onFirstCall("verifyWindowsPath");
export const createWindowsDirectory = onFirstCall("createWindowsDirectory");
export const restrictCreatedWindowsPath = onFirstCall(
  "restrictCreatedWindowsPath",
);
export const openWindowsStateLease = onFirstCall("openWindowsStateLease");
export const restrictWindowsPipe = onFirstCall("restrictWindowsPipe");
export const createOwnedWindowsJobHandle = onFirstCall(
  "createOwnedWindowsJobHandle",
);
export const openWindowsJobWitness = onFirstCall("openWindowsJobWitness");
