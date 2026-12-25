import { createRequire } from "node:module";
import { ServiceUnavailableError } from "./service-unavailable.js";
import { createJobOperations } from "./windows-jobs.js";
import { declareWindowsNative, type WindowsNative } from "./windows-native.js";
import {
  createPathOperations,
  createStateLeaseOperation,
} from "./windows-paths.js";
import {
  createWindowsSecurity,
  type WindowsSecurity,
} from "./windows-security.js";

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
let cached: ReturnType<typeof loadBindings> | undefined;
function bindings() {
  return (cached ??= loadBindings());
}
export function verifyWindowsPath(
  ...args: Parameters<ReturnType<typeof loadBindings>["verifyWindowsPath"]>
): ReturnType<ReturnType<typeof loadBindings>["verifyWindowsPath"]> {
  return bindings().verifyWindowsPath(...args);
}
export function createWindowsDirectory(
  ...args: Parameters<ReturnType<typeof loadBindings>["createWindowsDirectory"]>
): ReturnType<ReturnType<typeof loadBindings>["createWindowsDirectory"]> {
  return bindings().createWindowsDirectory(...args);
}
export function restrictCreatedWindowsPath(
  ...args: Parameters<
    ReturnType<typeof loadBindings>["restrictCreatedWindowsPath"]
  >
): ReturnType<ReturnType<typeof loadBindings>["restrictCreatedWindowsPath"]> {
  return bindings().restrictCreatedWindowsPath(...args);
}
export function openWindowsStateLease(
  ...args: Parameters<ReturnType<typeof loadBindings>["openWindowsStateLease"]>
): ReturnType<ReturnType<typeof loadBindings>["openWindowsStateLease"]> {
  return bindings().openWindowsStateLease(...args);
}
export function restrictWindowsPipe(
  ...args: Parameters<ReturnType<typeof loadBindings>["restrictWindowsPipe"]>
): ReturnType<ReturnType<typeof loadBindings>["restrictWindowsPipe"]> {
  return bindings().restrictWindowsPipe(...args);
}
export function createOwnedWindowsJobHandle(
  ...args: Parameters<
    ReturnType<typeof loadBindings>["createOwnedWindowsJobHandle"]
  >
): ReturnType<ReturnType<typeof loadBindings>["createOwnedWindowsJobHandle"]> {
  return bindings().createOwnedWindowsJobHandle(...args);
}
export function openWindowsJobWitness(
  ...args: Parameters<ReturnType<typeof loadBindings>["openWindowsJobWitness"]>
): ReturnType<ReturnType<typeof loadBindings>["openWindowsJobWitness"]> {
  return bindings().openWindowsJobWitness(...args);
}
