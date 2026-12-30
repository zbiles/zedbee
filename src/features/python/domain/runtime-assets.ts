import { sha256Hex } from "../../../shared/sha256.js";
import pins from "./pins.json" with { type: "json" };

export type RuntimeTarget = (typeof pins.targets)[number];

/** The pinned Ruff build for this machine. */
export function currentRuntimeTarget(): RuntimeTarget {
  const target = pins.targets.find(
    ({ os, cpu }) => os === process.platform && cpu === process.arch,
  );
  if (!target)
    throw new Error(
      `Python checks do not support ${process.platform}-${process.arch}.`,
    );
  if (process.platform === "linux") {
    const report = process.report?.getReport() as
      { header?: { glibcVersionRuntime?: string } } | undefined;
    if (!report?.header?.glibcVersionRuntime)
      throw new Error(
        "Python checks require GNU libc on Linux; musl is not supported.",
      );
  }
  return target;
}

export function ruffBinaryName(target: RuntimeTarget): string {
  return target.os === "win32" ? "ruff.exe" : "ruff";
}

export function verifyRuntimeAsset(bytes: Buffer, expected: string): void {
  if (sha256Hex(bytes) !== expected)
    throw new Error("Python runtime integrity check failed.");
}
