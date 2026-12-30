import { waitForAssertion } from "../../../helpers/wait-for-assertion.js";
import { PassThrough } from "node:stream";
import { stripVTControlCharacters } from "node:util";
import { render } from "ink-testing-library";
import { describe, expect, it, vi } from "vitest";
import { render as renderInk } from "ink";
import { InitApp } from "../../../../src/commands/init/screens/app.js";
import { alternateScreenRenderOptions as initRenderOptions } from "../../../../src/shared/ui/alternate-screen-render.js";
import { proposal, DEFAULT_TEST_ROWS } from "./app-fixture.js";

const ENABLE_MOUSE = "\u001b[?1000h\u001b[?1006h";

const DISABLE_MOUSE = "\u001b[?1006l\u001b[?1000l";

function sequenceCount(frames: readonly string[], sequence: string): number {
  return frames.reduce(
    (count, frame) => count + frame.split(sequence).length - 1,
    0,
  );
}

async function expectSequenceCount(
  frames: readonly string[],
  sequence: string,
  count: number,
): Promise<void> {
  await waitForAssertion(() =>
    expect(sequenceCount(frames, sequence)).toBe(count),
  );
}

function ThrowAfterMouseActivation(): never {
  throw new Error("render failed after mouse activation");
}

describe("InitApp", () => {
  it("enables mouse reporting once on mount without rendering the controls in the panel", async () => {
    const view = render(
      <InitApp
        proposal={proposal}
        proposalForSelection={() => proposal}
        width={80}
        terminalSize={{ columns: 80, rows: DEFAULT_TEST_ROWS }}
        color={false}
        animations={false}
        onDecision={() => undefined}
      />,
    );

    await expectSequenceCount(view.frames, ENABLE_MOUSE, 1);
    const panelFrames = view.frames.filter((frame) =>
      stripVTControlCharacters(frame).includes("SETUP"),
    );

    expect(panelFrames).not.toHaveLength(0);
    for (const frame of panelFrames) {
      expect(frame).not.toContain(ENABLE_MOUSE);
      expect(frame).not.toContain(DISABLE_MOUSE);
    }
  });

  it("disables mouse reporting when Apply exits the review", async () => {
    const onDecision = vi.fn();
    const view = render(
      <InitApp
        proposal={proposal}
        proposalForSelection={() => proposal}
        width={80}
        terminalSize={{ columns: 80, rows: DEFAULT_TEST_ROWS }}
        color={false}
        animations={false}
        onDecision={onDecision}
      />,
    );
    await expectSequenceCount(view.frames, ENABLE_MOUSE, 1);

    view.stdin.write("\r");
    await waitForAssertion(() =>
      expect(view.lastFrame()).toContain("APPLY CHANGES"),
    );
    view.stdin.write("y");

    await expectSequenceCount(view.frames, DISABLE_MOUSE, 1);
    expect(onDecision).toHaveBeenCalledOnce();
    expect(onDecision).toHaveBeenCalledWith(expect.objectContaining(proposal));
  });

  it("disables mouse reporting when setup is cancelled", async () => {
    const onDecision = vi.fn();
    const view = render(
      <InitApp
        proposal={proposal}
        proposalForSelection={() => proposal}
        width={80}
        terminalSize={{ columns: 80, rows: DEFAULT_TEST_ROWS }}
        color={false}
        animations={false}
        onDecision={onDecision}
      />,
    );
    await expectSequenceCount(view.frames, ENABLE_MOUSE, 1);

    view.stdin.write("n");

    await expectSequenceCount(view.frames, DISABLE_MOUSE, 1);
    expect(onDecision).toHaveBeenCalledOnce();
    expect(onDecision).toHaveBeenCalledWith(false);
  });

  it("disables mouse reporting when the component is unmounted", async () => {
    const view = render(
      <InitApp
        proposal={proposal}
        proposalForSelection={() => proposal}
        width={80}
        terminalSize={{ columns: 80, rows: DEFAULT_TEST_ROWS }}
        color={false}
        animations={false}
        onDecision={() => undefined}
      />,
    );
    await expectSequenceCount(view.frames, ENABLE_MOUSE, 1);

    view.unmount();

    await expectSequenceCount(view.frames, DISABLE_MOUSE, 1);
  });

  it("disables mouse reporting before the renderer leaves the alternate screen", async () => {
    const output: string[] = [];
    const stdout = new PassThrough() as PassThrough & NodeJS.WriteStream;
    const stderr = new PassThrough() as PassThrough & NodeJS.WriteStream;
    const stdin = new PassThrough() as PassThrough & NodeJS.ReadStream;
    Object.defineProperties(stdout, {
      columns: { value: 80 },
      isTTY: { value: true },
      rows: { value: DEFAULT_TEST_ROWS },
    });
    Object.defineProperties(stdin, {
      isTTY: { value: true },
      ref: { value: vi.fn() },
      setRawMode: { value: vi.fn() },
      unref: { value: vi.fn() },
    });
    stdout.on("data", (chunk: Buffer) => output.push(chunk.toString()));
    const cursorWrite = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    const app = renderInk(
      <InitApp
        proposal={proposal}
        proposalForSelection={() => proposal}
        width={80}
        terminalSize={{ columns: 80, rows: DEFAULT_TEST_ROWS }}
        color={false}
        animations={false}
        onDecision={() => undefined}
      />,
      {
        ...initRenderOptions(),
        stdout,
        stderr,
        stdin,
        debug: true,
        interactive: true,
      },
    );

    try {
      await waitForAssertion(() =>
        expect(output.join("")).toContain(ENABLE_MOUSE),
      );
      app.unmount();
      await app.waitUntilExit();

      const writes = output.join("");
      const enableIndex = writes.indexOf(ENABLE_MOUSE);
      const disableIndex = writes.indexOf(DISABLE_MOUSE);
      const alternateScreenExit = writes.indexOf("\u001b[?1049l");
      expect(disableIndex).toBeGreaterThan(enableIndex);
      expect(alternateScreenExit).toBeGreaterThan(disableIndex);
    } finally {
      cursorWrite.mockRestore();
      stdout.destroy();
      stderr.destroy();
      stdin.destroy();
    }
  });

  it("disables mouse reporting when rendering fails after activation", async () => {
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    const view = render(
      <InitApp
        proposal={proposal}
        proposalForSelection={() => proposal}
        width={80}
        terminalSize={{ columns: 80, rows: DEFAULT_TEST_ROWS }}
        color={false}
        animations={false}
        onDecision={() => undefined}
      />,
    );

    try {
      await expectSequenceCount(view.frames, ENABLE_MOUSE, 1);
      view.rerender(<ThrowAfterMouseActivation />);
      await expectSequenceCount(view.frames, DISABLE_MOUSE, 1);
    } finally {
      consoleError.mockRestore();
    }
  });
});

describe("runInitPrompt mouse fallback", () => {
  it("defensively disables reporting when waitUntilExit rejects without React cleanup", async () => {
    const failure = new Error("wait failed after mouse activation");
    const waitUntilExit = vi.fn(async () => Promise.reject(failure));
    const renderMock = vi.fn((_node: unknown, _options?: unknown) => {
      process.stdout.write(ENABLE_MOUSE);
      return { waitUntilExit };
    });
    const write = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    vi.resetModules();
    vi.doMock("ink", async () => {
      const actual = await vi.importActual<typeof import("ink")>("ink");
      return { ...actual, render: renderMock };
    });

    try {
      const { runInitPrompt } =
        await import("../../../../src/commands/init/screens/prompt.js");
      await expect(
        runInitPrompt(
          proposal,
          { width: 80, color: false, animations: false },
          { proposalForSelection: () => proposal },
        ),
      ).rejects.toThrow("wait failed after mouse activation");

      expect(waitUntilExit).toHaveBeenCalledOnce();
      expect(renderMock.mock.calls[0]?.[1]).toMatchObject({
        alternateScreen: true,
        exitOnCtrlC: false,
        patchConsole: false,
      });
      expect(write.mock.calls.map(([value]) => String(value))).toEqual([
        ENABLE_MOUSE,
        DISABLE_MOUSE,
      ]);
    } finally {
      write.mockRestore();
      vi.doUnmock("ink");
      vi.resetModules();
    }
  });
});
