import { ServiceUnavailableError } from "./service-unavailable.js";
import type { WindowsNative } from "./windows-native.js";
import type { WindowsSecurity } from "./windows-security.js";

export function createPathOperations(
  native: WindowsNative,
  security: WindowsSecurity,
) {
  const { open, errorCode, createDirectory, setSecurity } = native;
  const {
    securityAttributes,
    rejectReparsePoint,
    validHandle,
    checkedClose,
    withDescriptor,
    verify,
  } = security;
  // Annotated so the compiler narrows after each call that never returns.
  const fail: () => never = security.fail;
  function pathHandle(path: string, access = 0x20000 | 0x80): unknown {
    // OPEN_REPARSE_POINT inspects the lexical entry; BACKUP_SEMANTICS permits dirs.
    const handle = open(
      path,
      access,
      1 | 2,
      null,
      3,
      0x00200000 | 0x02000000,
      null,
    );
    if (!validHandle(handle)) fail();
    try {
      rejectReparsePoint(handle);
      return handle;
    } catch (error) {
      checkedClose(handle);
      throw error;
    }
  }
  function verifyWindowsPath(path: string, ownerOnly: boolean): void {
    // Ancestors need attribute inspection, not access to their security descriptor.
    const handle = pathHandle(path, ownerOnly ? 0x20000 | 0x80 : 0x80);
    try {
      if (ownerOnly) verify(handle, 1);
    } finally {
      checkedClose(handle);
    }
  }
  function createWindowsDirectory(path: string): void {
    withDescriptor((descriptor) => {
      const bytes = securityAttributes(descriptor);
      if (!createDirectory(path, bytes) && errorCode() !== 183) fail();
    });
    verifyWindowsPath(path, true);
  }
  /** Only the caller's just-created exclusive unpublished metadata file. */
  function restrictCreatedWindowsPath(path: string): void {
    const handle = pathHandle(path, 0x20000 | 0x40000 | 0x80000 | 0x80);
    try {
      withDescriptor((_descriptor, acl, owner) => {
        if (
          setSecurity(handle, 1, 1 | 4 | 0x80000000, owner, null, acl, null) !==
          0
        )
          throw new ServiceUnavailableError();
      });
      verify(handle, 1);
    } finally {
      checkedClose(handle);
    }
  }
  return {
    verifyWindowsPath,
    createWindowsDirectory,
    restrictCreatedWindowsPath,
  };
}

export function createStateLeaseOperation(
  native: WindowsNative,
  security: WindowsSecurity,
) {
  const { koffi, open, errorCode, fileInfo, lockFile, overlapped } = native;
  const {
    securityAttributes,
    rejectReparsePoint,
    validHandle,
    checkedClose,
    withDescriptor,
    verify,
  } = security;
  // Annotated so the compiler narrows after each call that never returns.
  const fail: () => never = security.fail;
  function openWindowsStateLease(
    path: string,
    create = true,
  ): { acquire(): boolean; close(): void } {
    let handle: unknown;
    withDescriptor((descriptor) => {
      const bytes = securityAttributes(descriptor);
      handle = open(
        path,
        0x80000000 | 0x40000000 | 0x20000,
        1 | 2,
        bytes,
        create ? 4 : 3,
        0x00200000,
        null,
      );
    });
    if (!validHandle(handle)) fail();
    try {
      rejectReparsePoint(handle);
      const standard = Buffer.alloc(24);
      if (
        !fileInfo(handle, 1, standard, standard.length) ||
        standard.readBigInt64LE(8) !== 0n ||
        standard.readUInt32LE(16) !== 1 ||
        standard[20] !== 0 ||
        standard[21] !== 0
      )
        throw new ServiceUnavailableError();
      verify(handle, 1);
      const overlap = Buffer.alloc(koffi.sizeof(overlapped));
      let closed = false,
        acquired = false;
      return {
        acquire() {
          if (closed) throw new ServiceUnavailableError();
          if (acquired) return true;
          if (lockFile(handle, 1 | 2, 0, 1, 0, overlap)) {
            acquired = true;
            return true;
          }
          if (errorCode() === 33) return false;
          throw new ServiceUnavailableError();
        },
        close() {
          if (!closed) {
            checkedClose(handle);
            closed = true;
          }
        },
      };
    } catch (error) {
      if (handle) checkedClose(handle);
      throw error;
    }
  }
  return openWindowsStateLease;
}
