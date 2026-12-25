export type Koffi = typeof import("koffi").default;
type NativeLibrary = ReturnType<Koffi["load"]>;

function declareOutputTypes(koffi: Koffi) {
  const ptr = koffi.out(koffi.pointer("void *"));
  const uint = koffi.out(koffi.pointer("uint32"));
  const integer = koffi.out(koffi.pointer("int"));
  return { ptr, uint, integer };
}

function declareHandleFunctions(kernel: NativeLibrary) {
  const close = kernel.func("int __stdcall CloseHandle(void *)");
  const free = kernel.func("void * __stdcall LocalFree(void *)");
  const errorCode = kernel.func("uint32 __stdcall GetLastError()");
  const open = kernel.func(
    "void * __stdcall CreateFileW(const char16_t *, uint32, uint32, void *, uint32, uint32, void *)",
  );
  const createDirectory = kernel.func(
    "int __stdcall CreateDirectoryW(const char16_t *, void *)",
  );
  const currentProcess = kernel.func("void * __stdcall GetCurrentProcess()");
  return { close, free, errorCode, open, createDirectory, currentProcess };
}

/** Token, SID, descriptor and access-control functions from advapi32. */
function declareSecurityFunctions(
  koffi: Koffi,
  security: NativeLibrary,
  { ptr, uint, integer }: ReturnType<typeof declareOutputTypes>,
) {
  const openToken = security.func("__stdcall", "OpenProcessToken", "int", [
    "void *",
    "uint32",
    ptr,
  ]);
  const getToken = security.func("__stdcall", "GetTokenInformation", "int", [
    "void *",
    "int",
    "void *",
    "uint32",
    uint,
  ]);
  const sidString = security.func(
    "__stdcall",
    "ConvertSidToStringSidW",
    "int",
    ["void *", ptr],
  );
  const parseSid = security.func("__stdcall", "ConvertStringSidToSidW", "int", [
    "str16",
    ptr,
  ]);
  const convert = security.func(
    "__stdcall",
    "ConvertStringSecurityDescriptorToSecurityDescriptorW",
    "int",
    ["str16", "uint32", ptr, "void *"],
  );
  const getDacl = security.func(
    "__stdcall",
    "GetSecurityDescriptorDacl",
    "int",
    ["void *", integer, ptr, integer],
  );
  const getSecurity = security.func("__stdcall", "GetSecurityInfo", "uint32", [
    "void *",
    "int",
    "uint32",
    ptr,
    "void *",
    ptr,
    "void *",
    ptr,
  ]);
  const setSecurity = security.func(
    "uint32 __stdcall SetSecurityInfo(void *, int, uint32, void *, void *, void *, void *)",
  );
  const getControl = security.func(
    "__stdcall",
    "GetSecurityDescriptorControl",
    "int",
    ["void *", koffi.out(koffi.pointer("uint16")), uint],
  );
  const equalSid = security.func("int __stdcall EqualSid(void *, void *)");
  const getAce = security.func("__stdcall", "GetAce", "int", [
    "void *",
    "uint32",
    ptr,
  ]);
  return {
    openToken,
    getToken,
    sidString,
    parseSid,
    convert,
    getDacl,
    getSecurity,
    setSecurity,
    getControl,
    equalSid,
    getAce,
  };
}

function declareFileFunctions(koffi: Koffi, kernel: NativeLibrary) {
  const fileInfo = kernel.func(
    "int __stdcall GetFileInformationByHandleEx(void *, int, void *, uint32)",
  );
  const lockFile = kernel.func(
    "int __stdcall LockFileEx(void *, uint32, uint32, uint32, uint32, void *)",
  );
  const attributes = koffi.struct({
    length: "uint32",
    descriptor: "void *",
    inherit: "int",
  });
  const overlapped = koffi.struct({
    internal: "uintptr_t",
    internalHigh: "uintptr_t",
    offset: "uint32",
    offsetHigh: "uint32",
    event: "void *",
  });
  return { fileInfo, lockFile, attributes, overlapped };
}

function declareJobFunctions(koffi: Koffi, kernel: NativeLibrary) {
  const createJob = kernel.func(
    "void * __stdcall CreateJobObjectW(void *, const char16_t *)",
  );
  const openJob = kernel.func(
    "void * __stdcall OpenJobObjectW(uint32, int, const char16_t *)",
  );
  const terminateJob = kernel.func(
    "int __stdcall TerminateJobObject(void *, uint32)",
  );
  const accounting = koffi.struct({
    totalUser: "int64",
    totalKernel: "int64",
    periodUser: "int64",
    periodKernel: "int64",
    pageFaults: "uint32",
    totalProcesses: "uint32",
    activeProcesses: "uint32",
    terminated: "uint32",
  });
  const queryJob = kernel.func(
    "int __stdcall QueryInformationJobObject(void *, int, void *, uint32, void *)",
  );
  return { createJob, openJob, terminateJob, accounting, queryJob };
}

/** Every native function and struct the Windows bindings use, in load order. */
export function declareWindowsNative(koffi: Koffi) {
  // Loaded only on Windows. All handles are noninherited and every descriptor is freed.
  const kernel = koffi.load("kernel32.dll"),
    security = koffi.load("advapi32.dll");
  const outputs = declareOutputTypes(koffi);
  return {
    koffi,
    ...declareHandleFunctions(kernel),
    ...declareSecurityFunctions(koffi, security, outputs),
    ...declareFileFunctions(koffi, kernel),
    ...declareJobFunctions(koffi, kernel),
  };
}
export type WindowsNative = ReturnType<typeof declareWindowsNative>;
