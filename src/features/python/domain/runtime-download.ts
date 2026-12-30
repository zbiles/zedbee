import { ZEDBEE_VERSION } from "../../../shared/package-version.js";
import { LIMITS } from "../../../shared/settings/limits.js";
import pins from "./pins.json" with { type: "json" };
import { verifyRuntimeAsset, type RuntimeTarget } from "./runtime-assets.js";

async function readAsset(
  body: ReadableStream<Uint8Array>,
  name: string,
  limit: number,
): Promise<Buffer> {
  const reader = body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > limit)
        throw new Error(`Python runtime asset ${name} is too large.`);
      parts.push(value);
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  }
  return Buffer.concat(parts, size);
}

async function downloadAsset(
  name: string,
  limit: number,
  expected: string,
  fetcher: typeof fetch,
): Promise<Buffer> {
  const url = `https://github.com/zbiles/zedbee/releases/download/v${ZEDBEE_VERSION}/${name}`;
  const response = await fetcher(url, {
    signal: AbortSignal.timeout(LIMITS.python.downloadMs),
  });
  if (!response.ok || !response.body)
    throw new Error(`Unable to download ${name} (HTTP ${response.status}).`);
  const declared = response.headers.get("content-length");
  if (declared && (!/^\d+$/.test(declared) || Number(declared) > limit)) {
    await response.body.cancel();
    throw new Error(`Python runtime asset ${name} is too large.`);
  }
  const bytes = await readAsset(response.body, name, limit);
  verifyRuntimeAsset(bytes, expected);
  return bytes;
}

/** Fetch the pinned parser and Ruff build, verifying each against its pin. */
export function downloadRuntime(
  target: RuntimeTarget,
  fetcher: typeof fetch,
): Promise<[parser: Buffer, binary: Buffer]> {
  return Promise.all([
    downloadAsset(
      pins.parserAsset,
      LIMITS.python.parserBytes,
      pins.parserSha256,
      fetcher,
    ),
    downloadAsset(
      target.asset,
      LIMITS.python.runtimeBytes,
      target.binarySha256,
      fetcher,
    ),
  ]);
}
