import { ServiceUnavailableError } from "./service-unavailable.js";
import type { WindowsNative } from "./windows-native.js";

/** Handle checks and error reporting shared by every Windows operation. */
function createHandleHelpers(native: WindowsNative) {
  const { koffi, close, errorCode, fileInfo, attributes } = native;
  function securityAttributes(descriptor: unknown): Buffer {
    const bytes = Buffer.alloc(koffi.sizeof(attributes));
    koffi.encode(bytes, attributes, {
      length: bytes.length,
      descriptor,
      inherit: 0,
    });
    return bytes;
  }
  function rejectReparsePoint(handle: unknown): void {
    const info = Buffer.alloc(8);
    if (!fileInfo(handle, 9, info, info.length) || info.readUInt32LE() & 0x400)
      throw new ServiceUnavailableError();
  }

  function fail(): never {
    const code = errorCode();
    if (code === 2 || code === 3)
      throw Object.assign(new ServiceUnavailableError(), { code: "ENOENT" });
    throw new ServiceUnavailableError();
  }
  function validHandle(handle: unknown): boolean {
    return (
      !!handle &&
      koffi.address(handle) !== (1n << BigInt(koffi.sizeof("void *") * 8)) - 1n
    );
  }
  function checkedClose(handle: unknown): void {
    if (!close(handle)) throw new ServiceUnavailableError();
  }
  return {
    securityAttributes,
    rejectReparsePoint,
    fail,
    validHandle,
    checkedClose,
  };
}
type HandleHelpers = ReturnType<typeof createHandleHelpers>;

/** Scoped access to the current user's SID and to owner-only descriptors. */
function createIdentityHelpers(native: WindowsNative, helpers: HandleHelpers) {
  const {
    koffi,
    free,
    errorCode,
    currentProcess,
    openToken,
    getToken,
    sidString,
    convert,
    getDacl,
  } = native;
  const { checkedClose } = helpers;
  // Annotated so the compiler narrows after each call that never returns.
  const fail: () => never = helpers.fail;
  function withIdentity<T>(run: (sid: unknown, text: string) => T): T {
    const token = [null];
    if (!openToken(currentProcess(), 8, token)) fail();
    try {
      const length = [0];
      getToken(token[0], 1, null, 0, length);
      if (errorCode() !== 122 || !length[0] || length[0] > 65536) fail();
      const bytes = Buffer.alloc(length[0]);
      if (!getToken(token[0], 1, bytes, bytes.length, length)) fail();
      const sid = koffi.decode(bytes, "void *");
      const text = [null];
      if (!sidString(sid, text)) fail();
      try {
        return run(sid, koffi.decode(text[0], "char16_t", -1) as string);
      } finally {
        free(text[0]);
      }
    } finally {
      checkedClose(token[0]);
    }
  }
  function withDescriptor<T>(
    run: (descriptor: unknown, acl: unknown, owner: unknown) => T,
    mode: "state" | "job" | "pipe" = "state",
  ): T {
    return withIdentity((sid, text) => {
      const descriptor = [null];
      if (
        !convert(
          `O:${text}D:P${mode === "pipe" ? "(D;;FA;;;S-1-5-2)" : ""}(A;${mode === "state" ? "OICI" : ""};${mode === "job" ? "GA" : "FA"};;;${text})`,
          1,
          descriptor,
          null,
        )
      )
        fail();
      try {
        const present = [0],
          acl = [null],
          defaulted = [0];
        if (
          !getDacl(descriptor[0], present, acl, defaulted) ||
          !present[0] ||
          !acl[0]
        )
          fail();
        return run(descriptor[0], acl[0], sid);
      } finally {
        free(descriptor[0]);
      }
    });
  }
  return { withIdentity, withDescriptor };
}
type IdentityHelpers = ReturnType<typeof createIdentityHelpers>;

/** Checks that an open object is owned by, and only open to, this user. */
function createVerifier(
  native: WindowsNative,
  helpers: HandleHelpers,
  { withIdentity }: IdentityHelpers,
) {
  const { koffi, free, parseSid, getSecurity, getControl, equalSid, getAce } =
    native;
  // Annotated so the compiler narrows after each call that never returns.
  const fail: () => never = helpers.fail;
  function verify(handle: unknown, kind: number, pipe = false): void {
    withIdentity((sid) => {
      const descriptor = [null],
        owner = [null],
        acl = [null];
      if (
        getSecurity(handle, kind, 1 | 4, owner, null, acl, null, descriptor) !==
        0
      )
        throw new ServiceUnavailableError();
      try {
        const control = [0],
          revision = [0];
        if (
          !owner[0] ||
          !acl[0] ||
          !equalSid(owner[0], sid) ||
          !getControl(descriptor[0], control, revision) ||
          !(control[0]! & 0x1000)
        )
          throw new ServiceUnavailableError();
        const header = Buffer.from(
          koffi.decode(acl[0], "uint8", 8) as number[],
        );
        const count = pipe ? 2 : 1;
        if (header.readUInt16LE(4) !== count)
          throw new ServiceUnavailableError();
        for (let index = 0; index < count; index++) {
          const denyNetwork = pipe && index === 0;
          const ace = [null];
          if (!getAce(acl[0], index, ace)) fail();
          const entry = Buffer.from(
            koffi.decode(ace[0], "uint8", 8) as number[],
          );
          const size = entry.readUInt16LE(2),
            mask = entry.readUInt32LE(4);
          if (
            entry[0] !== (denyNetwork ? 1 : 0) ||
            (pipe ? entry[1] !== 0 : (entry[1]! & ~3) !== 0) ||
            size < 16 ||
            size > 1024 ||
            (pipe
              ? mask !== 0x001f01ff
              : mask !== 0x001f01ff &&
                mask !== 0x10000000 &&
                mask !== 0x001f001f &&
                mask !== 0x001f003f)
          )
            throw new ServiceUnavailableError();
          const aceBytes = Buffer.from(
            koffi.decode(ace[0], "uint8", size) as number[],
          );
          if (denyNetwork) {
            const network = [null];
            if (!parseSid("S-1-5-2", network)) fail();
            try {
              if (!equalSid(aceBytes.subarray(8), network[0]))
                throw new ServiceUnavailableError();
            } finally {
              free(network[0]);
            }
          } else if (!equalSid(aceBytes.subarray(8), sid))
            throw new ServiceUnavailableError();
        }
      } finally {
        free(descriptor[0]);
      }
    });
  }
  return verify;
}

export function createWindowsSecurity(native: WindowsNative) {
  const helpers = createHandleHelpers(native);
  const identity = createIdentityHelpers(native, helpers);
  return {
    ...helpers,
    ...identity,
    verify: createVerifier(native, helpers, identity),
  };
}
export type WindowsSecurity = ReturnType<typeof createWindowsSecurity>;
