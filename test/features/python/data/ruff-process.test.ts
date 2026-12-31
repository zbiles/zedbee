import { mkdtempSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { runRuff } from "../../../../src/features/python/data/ruff-process.js";
import { removedAfterEach } from "../../../helpers/removed-after-each.js";

const roots = removedAfterEach();
/** Long enough for a busy computer; nothing waits this long when it works. */
const PATIENT_MS = 600_000;

it.skipIf(process.platform === "win32")(
  "waits for a cancelled runner to exit",
  async () => {
    const cwd = mkdtempSync(join(tmpdir(), "zedbee-ruff-process-"));
    roots.push(cwd);
    const controller = new AbortController();
    const running = runRuff({
      executable: "/bin/sh",
      args: ["-c", "echo $$ > pid; exec sleep 600"],
      cwd,
      timeoutMs: PATIENT_MS,
      signal: controller.signal,
    });
    // The shell creates the file before it writes the process ID.
    const pid = await vi.waitFor(
      async () => {
        const text = await readFile(join(cwd, "pid"), "utf8");
        expect(text).toMatch(/^\d+\n$/u);
        return Number(text);
      },
      { timeout: PATIENT_MS, interval: 10 },
    );
    controller.abort();
    await expect(running).rejects.toMatchObject({ name: "AbortError" });
    expect(() => process.kill(pid, 0)).toThrow();
  },
);
