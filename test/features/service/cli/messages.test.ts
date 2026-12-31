import { beforeEach, expect, it, vi } from "vitest";
import { executeServiceCommand } from "../../../../src/features/service/cli/command.js";
import * as client from "../../../../src/features/service/domain/client.js";

vi.mock("../../../../src/features/service/domain/client.js", () => ({
  serviceStatus: vi.fn(),
  stopService: vi.fn(),
}));

beforeEach(() => vi.resetAllMocks());

async function run(
  operation: "status" | "stop",
  status: Awaited<ReturnType<typeof client.serviceStatus>>,
) {
  vi.mocked(client.serviceStatus).mockResolvedValue(status);
  vi.mocked(client.stopService).mockResolvedValue(status);
  let text = "";
  const exitCode = await executeServiceCommand(operation, "text", {
    writeStdout: (chunk: string) => void (text += chunk),
    writeStderr: () => {},
  });
  return { exitCode, text };
}

it("limits stopped to this installation", async () => {
  const { exitCode, text } = await run("stop", { state: "stopped" });
  expect(exitCode).toBe(0);
  expect(text).toContain("This Zedbee installation's analyzer service");
});

it("says what to do when the service is unavailable", async () => {
  const { exitCode, text } = await run("status", { state: "unavailable" });
  expect(exitCode).toBe(2);
  expect(text).toContain("retry in a moment");
  expect(text).toContain("zedbee scan --no-service");
});

it("reports a running service's sessions and workers", async () => {
  const running = {
    state: "running",
    pid: 1,
    activeSessions: 2,
    concurrency: 4,
  } as const;
  expect((await run("status", running)).text).toBe(
    "Zedbee analyzer service is running (2 active sessions, 4 workers).\n",
  );
});
