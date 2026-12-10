import type { InitSelection } from "../../src/init/selection-policy.js";
import { waitForAssertion } from "../helpers/wait-for-assertion.js";
import { PassThrough } from "node:stream";
import { stripVTControlCharacters } from "node:util";
import { render } from "ink-testing-library";
import { describe, expect, it, vi } from "vitest";
import { render as renderInk } from "ink";
import {
  CHECK_IDS,
  type CheckId,
  type ProfileId,
} from "../../src/config/schema.js";
import type {
  InitFileChange,
  InitFormattingChoice,
  InitHookChoice,
  InitProposal,
} from "../../src/init/types.js";
import {
  InitApp,
  initMaxFps,
  initRenderOptions,
  type InitAppProps,
} from "../../src/ui/init-app.js";
import { pixelBeeWidth } from "../../src/ui/pixel-bee.js";
import { pixelWordmarkWidth } from "../../src/ui/pixel-wordmark.js";

const ENABLE_MOUSE = "\u001b[?1000h\u001b[?1006h";
const DISABLE_MOUSE = "\u001b[?1006l\u001b[?1000l";

const proposal: InitProposal = {
  repositoryRoot: "/repo",
  profile: "recommended",
  hook: "raw",
  detectedEnvironments: ["javascript", "typescript"],
  recommendedChecks: ["formatting", "lint", "types"],
  vulnerabilityScanningAvailable: true,
  osvUnavailable: "block",
  networkChecks: [],
  limitations: [],
  hookActivation: {
    status: "active",
    message: "The proposed raw hook directly invokes Zedbee.",
  },
  files: [],
};

const DEFAULT_TEST_ROWS = 120;

describe("GitHub workflow setup choice", () => {
  const workflowFile = fileChange(".github/workflows/zedbee.yml", null);
  const available: InitProposal = {
    ...proposal,
    workflowAvailable: true,
    workflow: "none",
  };
  const select: InitAppProps["proposalForSelection"] = ({
    profile,
    checks,
    osvUnavailable = "block",
    workflow = "none",
  }) => ({
    ...available,
    profile,
    recommendedChecks: checks ?? available.recommendedChecks,
    osvUnavailable,
    workflow,
    files: workflow === "github" ? [workflowFile] : [],
  });

  it("defaults to no workflow and applies without adding a workflow file", async () => {
    const onDecision = vi.fn();
    const view = render(
      <InitApp
        proposal={available}
        proposalForSelection={select}
        width={130}
        terminalSize={{ columns: 130, rows: DEFAULT_TEST_ROWS }}
        color={false}
        animations={false}
        onDecision={onDecision}
      />,
    );
    await settleInput();
    expect(view.lastFrame()).toContain("[ ] Add GitHub pull-request workflow");
    view.stdin.write("\r");
    await waitForAssertion(() =>
      expect(view.lastFrame()).toContain("GitHub pull-request workflow: none"),
    );
    expect(view.lastFrame()).not.toContain(".github/workflows/zedbee.yml");
    view.stdin.write("\r");
    await waitForAssertion(() =>
      expect(onDecision).toHaveBeenCalledWith(
        expect.objectContaining({ workflow: "none", files: [] }),
      ),
    );
    view.unmount();
  });

  it("keeps the workflow through tracking, profile, checks, review, back, and apply", async () => {
    const onDecision = vi.fn();
    const view = render(
      <InitApp
        proposal={available}
        proposalForSelection={select}
        width={130}
        terminalSize={{ columns: 130, rows: DEFAULT_TEST_ROWS }}
        color={false}
        animations={false}
        onDecision={onDecision}
      />,
    );
    await settleInput();
    for (let i = 0; i < 3; i += 1) {
      view.stdin.write("\u001b[A");
      await settleInput();
    }
    await waitForAssertion(() =>
      expect(view.lastFrame()).toContain(
        "➜ [ ] Add GitHub pull-request workflow",
      ),
    );
    view.stdin.write(" ");
    await waitForAssertion(() =>
      expect(view.lastFrame()).toContain(
        "[✽] Add GitHub pull-request workflow",
      ),
    );
    view.stdin.write("\u001b[B");
    await settleInput();
    view.stdin.write(" ");
    await waitForAssertion(() =>
      expect(view.lastFrame()).toContain("[ ] Enable usage tracking"),
    );
    view.stdin.write("\r");
    await waitForAssertion(() => {
      expect(view.lastFrame()).toContain("GitHub pull-request workflow: add");
      expect(view.lastFrame()).toContain(".github/workflows/zedbee.yml");
      expect(view.lastFrame()).toContain(
        "Create the GitHub pull-request workflow",
      );
    });
    expect(onDecision).not.toHaveBeenCalled();
    view.stdin.write("b");
    await waitForAssertion(() =>
      expect(view.lastFrame()).toContain(
        "[✽] Add GitHub pull-request workflow",
      ),
    );
    view.stdin.write("\u001b[A");
    await settleInput();
    view.stdin.write("\u001b[D");
    await settleInput();
    view.stdin.write("\r");
    await waitForAssertion(() =>
      expect(view.lastFrame()).toContain("GitHub pull-request workflow: none"),
    );
    expect(view.lastFrame()).not.toContain(".github/workflows/zedbee.yml");
    view.stdin.write("b");
    await settleInput();
    view.stdin.write("\u001b[C");
    await waitForAssertion(() =>
      expect(view.lastFrame()).toContain(
        "[✽] Add GitHub pull-request workflow",
      ),
    );
    view.stdin.write("\u001b[B");
    await settleInput();
    view.stdin.write("\u001b[B");
    await settleInput();
    view.stdin.write("\u001b[B");
    await settleInput();
    view.stdin.write("\u001b[C");
    await settleInput();
    view.stdin.write("\u001b[B");
    await settleInput();
    view.stdin.write(" ");
    await settleInput();
    view.stdin.write("\r");
    await waitForAssertion(() =>
      expect(view.lastFrame()).toContain("APPLY CHANGES"),
    );
    view.stdin.write("y");
    await waitForAssertion(() =>
      expect(onDecision).toHaveBeenCalledWith(
        expect.objectContaining({
          workflow: "github",
          files: [workflowFile],
          telemetryEnabled: false,
          profile: "thorough",
          recommendedChecks: ["lint", "types"],
        }),
      ),
    );
    view.unmount();
  });

  it.each([
    ["configure", "n"],
    ["review", "n"],
    ["configure", "\u0003"],
    ["review", "\u0003"],
  ])(
    "cancels an initially selected workflow from %s with %j without applying",
    async (phase, key) => {
      const onDecision = vi.fn();
      const selected = { ...available, workflow: "github" as const };
      const view = render(
        <InitApp
          proposal={selected}
          proposalForSelection={select}
          width={130}
          terminalSize={{ columns: 130, rows: DEFAULT_TEST_ROWS }}
          color={false}
          animations={false}
          onDecision={onDecision}
        />,
      );
      await waitForAssertion(() =>
        expect(view.lastFrame()).toContain(
          "[✽] Add GitHub pull-request workflow",
        ),
      );
      if (phase === "review") {
        view.stdin.write("\r");
        await waitForAssertion(() =>
          expect(view.lastFrame()).toContain(".github/workflows/zedbee.yml"),
        );
      }
      view.stdin.write(key!);
      await waitForAssertion(() =>
        expect(onDecision).toHaveBeenCalledExactlyOnceWith(false),
      );
      view.unmount();
    },
  );

  it("shows an unavailable workflow reason without adding a selectable choice", async () => {
    const existing: InitProposal = {
      ...available,
      workflowAvailable: false,
      workflowMessage:
        "Existing .github/workflows/zedbee.yml will be preserved.",
    };
    const view = render(
      <InitApp
        proposal={existing}
        proposalForSelection={() => existing}
        width={130}
        terminalSize={{ columns: 130, rows: DEFAULT_TEST_ROWS }}
        color={false}
        animations={false}
        onDecision={vi.fn()}
      />,
    );
    await waitForAssertion(() =>
      expect(view.lastFrame()).toContain(existing.workflowMessage),
    );
    expect(view.lastFrame()).not.toContain("Add GitHub pull-request workflow");
    view.stdin.write("\u001b[A");
    await settleInput();
    view.stdin.write("\u001b[A");
    await waitForAssertion(() =>
      expect(view.lastFrame()).toContain("➜ [✽] Enable usage tracking"),
    );
    view.unmount();
  });

  it.each([
    { columns: 40, rows: 18 },
    { columns: 60, rows: 24 },
  ])(
    "reveals the workflow choice in a $columns×$rows terminal",
    async (size) => {
      const view = render(
        <InitApp
          proposal={available}
          proposalForSelection={select}
          width={size.columns}
          terminalSize={size}
          color={false}
          animations={false}
          onDecision={vi.fn()}
        />,
      );
      await settleInput();
      for (let i = 0; i < 3; i += 1) {
        view.stdin.write("\u001b[A");
        await settleInput();
      }
      await waitForAssertion(() =>
        expect(view.lastFrame()).toContain("➜ [ ] Add GitHub"),
      );
      view.stdin.write("\u001b[C");
      await waitForAssertion(() =>
        expect(view.lastFrame()).toContain("➜ [✽] Add GitHub"),
      );
      expect(renderedLines(view.lastFrame()!)).toHaveLength(size.rows);
      expect(
        Math.max(
          ...renderedLines(view.lastFrame()!).map((line) => [...line].length),
        ),
      ).toBeLessThanOrEqual(size.columns);
      view.unmount();
    },
  );
});

describe("hook setup choices", () => {
  it.each([false, true])(
    "respects a saved opt-out and an environment override (%s)",
    async (override) => {
      const selected = {
        ...proposal,
        telemetryEnabled: false,
        telemetryDisabledByEnvironment: override,
      };
      const view = render(
        <InitApp
          proposal={selected}
          proposalForSelection={() => selected}
          width={130}
          terminalSize={{ columns: 130, rows: 120 }}
          color={false}
          animations={false}
          onDecision={vi.fn()}
        />,
      );
      await settleInput();
      expect(view.lastFrame()).toContain("[ ] Enable usage tracking");
      view.stdin.write("\u001b[A");
      await settleInput();
      view.stdin.write("\u001b[A");
      await settleInput();
      view.stdin.write(" ");
      await settleInput();
      expect(view.lastFrame()).toContain(
        override ? "[ ] Enable usage tracking" : "[✽] Enable usage tracking",
      );
      view.unmount();
    },
  );
  it("offers usage tracking at the end of setup and carries an opt-out into review", async () => {
    const onDecision = vi.fn();
    const view = render(
      <InitApp
        proposal={proposal}
        proposalForSelection={() => proposal}
        width={130}
        terminalSize={{ columns: 130, rows: 120 }}
        color={false}
        animations={false}
        onDecision={onDecision}
      />,
    );
    await settleInput();
    expect(view.lastFrame()).toContain("[✽] Enable usage tracking");
    expect(view.lastFrame()).toContain(
      "Share usage, issue types and AI tool detection to improve Swarm",
    );
    view.stdin.write("\u001b[A");
    await settleInput();
    view.stdin.write("\u001b[A");
    await settleInput();
    view.stdin.write(" ");
    await settleInput();
    expect(view.lastFrame()).toContain("[ ] Enable usage tracking");
    view.stdin.write("\r");
    await settleInput();
    expect(view.lastFrame()).toContain("Usage tracking: disabled");
    view.stdin.write("b");
    await settleInput();
    expect(view.lastFrame()).toContain("[ ] Enable usage tracking");
    view.stdin.write("\r");
    await settleInput();
    view.stdin.write("y");
    await settleInput();
    expect(onDecision).toHaveBeenCalledWith(
      expect.objectContaining({ telemetryEnabled: false }),
    );
    view.unmount();
  });
  it("aligns hook guidance and detected environments with the setup labels", async () => {
    const selectable: InitProposal = {
      ...proposal,
      hook: "husky",
      hookSelection: "tracked",
      hookChoices: ["none", "tracked", "raw"],
      hookActivation: {
        status: "active",
        message: "Tracked hook configured.",
        remediation: "Commit the tracked .husky files.",
      },
    };
    const view = render(
      <InitApp
        proposal={selectable}
        proposalForSelection={() => selectable}
        width={130}
        terminalSize={{ columns: 130, rows: 120 }}
        color={false}
        animations={false}
        onDecision={vi.fn()}
      />,
    );
    await settleInput();
    const lines = view.lastFrame()!.split("\n");
    const next = lines.findIndex((line) => line.includes("Files to stage:"));
    const profile = lines.find((line) => line.includes("Profile:"))!;
    const detected = lines.find((line) => line.includes("Detected:"))!;
    expect(next).toBeGreaterThan(0);
    expect(lines[next]!.indexOf("Files to stage:")).toBe(
      profile.indexOf("Profile:"),
    );
    expect(detected.indexOf("Detected:")).toBe(profile.indexOf("Profile:"));
    expect(lines[next - 1]!.replace(/[│┃█]/gu, "").trim()).toBe("");
    expect(lines[next + 1]!.replace(/[│┃█]/gu, "").trim()).toBe("");
    view.unmount();
  });
  it("presents structured staging commands and the prepare-script advice", async () => {
    const selectable: InitProposal = {
      ...proposal,
      hook: "husky",
      hookSelection: "tracked",
      hookChoices: ["none", "tracked"],
      hookActivation: {
        status: "active",
        runtimeTracking: "tracked",
        message:
          "Existing worktrees get these hooks when they include that commit.",
        remediation: "Plain text staging instructions",
        stagingDetails: {
          intro: "Stage the hook scripts and .husky/.gitattributes, then run:",
          commands: [
            "git add --chmod=+x -f -- .husky/_/pre-commit",
            "git add -f -- .husky/_/h .husky/_/LICENSE.zedbee-husky",
          ],
          prepareScript: true,
        },
      },
    };
    const view = render(
      <InitApp
        proposal={selectable}
        proposalForSelection={() => selectable}
        width={130}
        terminalSize={{ columns: 130, rows: 120 }}
        color={false}
        animations={false}
        onDecision={vi.fn()}
      />,
    );
    await settleInput();
    const frame = view.lastFrame()!;
    expect(frame).toContain("Files to stage");
    expect(frame).toContain("git add --chmod=+x -f -- .husky/_/pre-commit");
    expect(frame).toContain(
      "git add -f -- .husky/_/h .husky/_/LICENSE.zedbee-husky",
    );
    expect(frame).toContain("Commit the prepare script in package.json too.");
    expect(frame).not.toContain("Plain text staging instructions");
    view.unmount();
  });

  it("lets users turn installation off and choose local instead of tracked", async () => {
    const onDecision = vi.fn();
    const selectable: InitProposal = {
      ...proposal,
      hook: "husky",
      hookSelection: "tracked",
      hookChoices: ["none", "tracked", "raw"],
    };
    const view = render(
      <InitApp
        proposal={selectable}
        proposalForSelection={({ hook: selection = "tracked" }) => ({
          ...selectable,
          hookSelection: selection,
          hook:
            selection === "none"
              ? "none"
              : selection === "raw"
                ? "raw"
                : "husky",
        })}
        width={109}
        terminalSize={{ columns: 109, rows: 120 }}
        color={false}
        animations={false}
        onDecision={onDecision}
      />,
    );
    await settleInput();
    expect(view.lastFrame()).toContain("Tracked hooks (Recommended)");
    expect(view.lastFrame()).not.toContain("Method: Husky");
    view.stdin.write("\u001b[B");
    await settleInput();
    view.stdin.write(" ");
    await settleInput();
    expect(view.lastFrame()).not.toContain("Tracked hooks (Recommended)");
    view.stdin.write(" ");
    await settleInput();
    view.stdin.write("\u001b[B");
    await settleInput();
    view.stdin.write("\u001b[C");
    await settleInput();
    view.stdin.write("\r");
    await settleInput();
    view.stdin.write("\r");
    await settleInput();
    expect(onDecision.mock.calls[0]?.[0].hook).toBe("raw");
  });

  it("keeps the recommended label visible when ordinary Husky is selected", async () => {
    const selectable: InitProposal = {
      ...proposal,
      hook: "husky",
      hookSelection: "tracked",
      hookChoices: ["none", "husky", "tracked"],
    };
    const view = render(
      <InitApp
        proposal={selectable}
        proposalForSelection={({ hook: selection = "tracked" }) => ({
          ...selectable,
          hookSelection: selection,
        })}
        width={130}
        terminalSize={{ columns: 130, rows: 120 }}
        color={false}
        animations={false}
        onDecision={vi.fn()}
      />,
    );
    await settleInput();
    expect(view.lastFrame()).toContain("[✽] Tracked hooks (Recommended)");
    expect(view.lastFrame()).toContain(
      "Commit these hooks to run Swarm in worktrees you or your agents create.",
    );
    expect(view.lastFrame()).toContain(
      "[ ] Set up hooks separately in each checkout",
    );
    const frame = view.lastFrame()!;
    const rows = frame.split("\n");
    const help = rows.findIndex((row) => row.includes("Commit these hooks"));
    const install = rows.find((row) => row.includes("Install pre-commit"))!;
    expect(rows[help - 1]!.replace(/[│┃█]/gu, "").trim()).toBe("");
    expect(rows[help]!.indexOf("Commit these hooks")).toBe(
      install.indexOf("Install pre-commit"),
    );
    expect(frame.indexOf("Tracked hooks (Recommended)")).toBeLessThan(
      frame.indexOf("Commit these hooks"),
    );
    expect(frame.indexOf("Commit these hooks")).toBeLessThan(
      frame.indexOf("Set up hooks separately in each checkout"),
    );
    view.stdin.write("\u001b[B");
    await settleInput();
    view.stdin.write("\u001b[B");
    await settleInput();
    view.stdin.write(" ");
    await settleInput();
    expect(view.lastFrame()).toContain("[ ] Tracked hooks (Recommended)");
    expect(view.lastFrame()).toContain(
      "[✽] Set up hooks separately in each checkout",
    );
    view.stdin.write(" ");
    await settleInput();
    expect(view.lastFrame()).toContain("[✽] Tracked hooks (Recommended)");
    view.unmount();
  });

  it("aligns wrapped hook guidance with the installation label", async () => {
    const selectable: InitProposal = {
      ...proposal,
      hook: "husky",
      hookSelection: "tracked",
      hookChoices: ["none", "tracked", "husky"],
    };
    const view = render(
      <InitApp
        proposal={selectable}
        proposalForSelection={() => selectable}
        width={75}
        terminalSize={{ columns: 75, rows: 120 }}
        color={false}
        animations={false}
        onDecision={vi.fn()}
      />,
    );
    await settleInput();
    const rows = view.lastFrame()!.split("\n");
    const install = rows.find((row) => row.includes("Install pre-commit"))!;
    const help = rows.findIndex((row) => row.includes("Commit these hooks"));
    expect(help).toBeGreaterThan(0);
    expect(rows[help]!.indexOf("Commit these hooks")).toBe(
      install.indexOf("Install pre-commit"),
    );
    const continuation = rows[help + 1]!.replace(/[│┃█]/gu, " ");
    expect(continuation.trim()).not.toBe("");
    expect(continuation.search(/\S/u)).toBe(
      install.indexOf("Install pre-commit"),
    );
    view.unmount();
  });

  it("labels the sole tracked option and explains its benefit", async () => {
    const selectable: InitProposal = {
      ...proposal,
      hook: "husky",
      hookSelection: "tracked",
      hookChoices: ["none", "tracked"],
    };
    const view = render(
      <InitApp
        proposal={selectable}
        proposalForSelection={() => selectable}
        width={130}
        terminalSize={{ columns: 130, rows: 120 }}
        color={false}
        animations={false}
        onDecision={vi.fn()}
      />,
    );
    await settleInput();
    expect(view.lastFrame()).toContain("Tracked hooks (Recommended)");
    expect(view.lastFrame()).toContain(
      "Commit these hooks to run Swarm in worktrees you or your agents create.",
    );
    view.unmount();
  });

  it("skips scope choices when an existing manager is reused and applies No", async () => {
    const onDecision = vi.fn();
    const selectable: InitProposal = {
      ...proposal,
      hook: "lefthook",
      hookSelection: "lefthook",
      hookChoices: ["none", "lefthook"],
    };
    const view = render(
      <InitApp
        proposal={selectable}
        proposalForSelection={({ hook: selection = "lefthook" }) => ({
          ...selectable,
          hookSelection: selection,
          hook: selection === "none" ? "none" : "lefthook",
        })}
        width={109}
        terminalSize={{ columns: 109, rows: 120 }}
        color={false}
        animations={false}
        onDecision={onDecision}
      />,
    );
    await settleInput();
    expect(view.lastFrame()).not.toContain("Tracked hooks (Recommended)");
    expect(view.lastFrame()).toContain("existing tracked integration");
    expect(view.lastFrame()).not.toContain("Commit these hooks to run Swarm");
    view.stdin.write("\u001b[B");
    await settleInput();
    view.stdin.write(" ");
    await settleInput();
    view.stdin.write("\r");
    await settleInput();
    view.stdin.write("\r");
    await settleInput();
    expect(onDecision.mock.calls[0]?.[0].hook).toBe("none");
  });
});
const SHORT_TERMINAL = Object.freeze({ columns: 109, rows: 20 });

function lastVisibleFrame(view: {
  readonly frames: readonly string[];
}): string {
  return view.frames.findLast(
    (frame) => stripVTControlCharacters(frame).trim().length > 0,
  )!;
}

function setupFrame(
  value: InitProposal,
  width = 80,
  rows = DEFAULT_TEST_ROWS,
): string {
  const view = render(
    <InitApp
      proposal={value}
      proposalForSelection={() => value}
      width={width}
      terminalSize={{ columns: width, rows }}
      color={false}
      animations={false}
      onDecision={() => undefined}
    />,
  );
  return lastVisibleFrame(view);
}

function renderedLines(frame: string): readonly string[] {
  return stripVTControlCharacters(frame).split("\n");
}

function visibleContentLines(frame: string): readonly string[] {
  return renderedLines(frame).slice(1, -1);
}

function expectScrolledDownBy(
  before: string,
  after: string,
  rowCount: number,
): void {
  const beforeRows = visibleContentLines(before);
  const afterRows = visibleContentLines(after);
  expect(afterRows.slice(0, -rowCount)).toEqual(beforeRows.slice(rowCount));
}

async function settleInput(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve));
}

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

function fileChange(
  relativePath: string,
  before: string | null,
): InitFileChange {
  return {
    relativePath,
    before,
    after: "updated contents",
    beforeHash: before === null ? null : "before-hash",
    afterHash: "after-hash",
    diff: `DO NOT SHOW DIFF FOR ${relativePath}`,
    mode: 0o644,
  };
}

function scrollableReviewProposal(): InitProposal {
  return {
    ...proposal,
    files: [
      fileChange(".zedbeerc.jsonc", null),
      fileChange("package.json", "existing manifest"),
      fileChange(".git/hooks/pre-commit", null),
    ],
  };
}

function tallReviewProposal(): InitProposal {
  return {
    ...proposal,
    files: Array.from({ length: 16 }, (_, index) =>
      fileChange(`generated-${String(index + 1).padStart(2, "0")}.txt`, null),
    ),
  };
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

  it("clips the whole branded setup frame to a short live terminal", async () => {
    const view = render(
      <InitApp
        proposal={proposal}
        proposalForSelection={() => proposal}
        width={80}
        terminalSize={SHORT_TERMINAL}
        color={false}
        animations={false}
        onDecision={() => undefined}
      />,
    );

    await waitForAssertion(() =>
      expect(view.lastFrame()).toContain("↓ MORE BELOW"),
    );
    const frame = view.lastFrame()!;
    const lines = renderedLines(frame);

    expect(lines).toHaveLength(20);
    expect(frame).toContain("▀▀▀▀█ █▀▀▀▀");
    expect(frame).toContain("➜ Profile:");
    expect(frame).not.toContain("CHECKS");
    expect(frame).not.toContain("VULNERABILITY SERVICE OUTAGES");
    expect(frame).not.toContain("REVIEW CHANGES");
    expect(
      Math.max(...lines.map((line) => [...line].length)),
    ).toBeLessThanOrEqual(109);
  });

  it("reveals a newly focused setup row only after it crosses the viewport edge", async () => {
    const view = render(
      <InitApp
        proposal={proposal}
        proposalForSelection={() => proposal}
        width={80}
        terminalSize={{ ...SHORT_TERMINAL, rows: 23 }}
        color={false}
        animations={false}
        onDecision={() => undefined}
      />,
    );
    await waitForAssertion(() =>
      expect(view.lastFrame()).toContain("↓ MORE BELOW"),
    );

    view.stdin.write("\u001b[<65;20;8M");
    view.stdin.write("\u001b[<65;20;8M");
    await waitForAssertion(() =>
      expect(visibleContentLines(view.lastFrame()!)[0]).toContain("█▀▀▀▀"),
    );
    const manuallyScrolledTop = visibleContentLines(view.lastFrame()!)[0];

    view.stdin.write("\u001b[B");
    await waitForAssertion(() =>
      expect(view.lastFrame()).toContain("➜ [✽] formatting"),
    );
    expect(visibleContentLines(view.lastFrame()!)[0]).toBe(manuallyScrolledTop);

    view.stdin.write("\u001b[B");
    view.stdin.write("\u001b[B");
    await settleInput();
    expect(visibleContentLines(view.lastFrame()!)[0]).toBe(manuallyScrolledTop);

    view.stdin.write("\u001b[B");
    await waitForAssertion(() =>
      expect(visibleContentLines(view.lastFrame()!).at(-1)).toContain(
        "➜ [ ] cyclomaticComplexity",
      ),
    );
    expect(visibleContentLines(view.lastFrame()!)[0]).not.toBe(
      manuallyScrolledTop,
    );

    const clippedRevealTop = visibleContentLines(view.lastFrame()!)[0];
    view.stdin.write("\u001b[A");
    await waitForAssertion(() =>
      expect(view.lastFrame()).toContain("➜ [✽] types"),
    );
    expect(visibleContentLines(view.lastFrame()!)[0]).toBe(clippedRevealTop);
  });

  it("minimally reveals a clipped setup target above the viewport", async () => {
    const view = render(
      <InitApp
        proposal={proposal}
        proposalForSelection={() => proposal}
        width={80}
        terminalSize={SHORT_TERMINAL}
        color={false}
        animations={false}
        onDecision={() => undefined}
      />,
    );
    await waitForAssertion(() =>
      expect(view.lastFrame()).toContain("↓ MORE BELOW"),
    );

    for (let index = 0; index < CHECK_IDS.length; index += 1) {
      view.stdin.write("\u001b[B");
    }
    await waitForAssertion(() =>
      expect(view.lastFrame()).toContain("➜ [ ] vulnerabilities"),
    );
    const lowerTop = visibleContentLines(view.lastFrame()!)[0];

    for (let index = 0; index < CHECK_IDS.length - 1; index += 1) {
      view.stdin.write("\u001b[A");
    }
    await waitForAssertion(() =>
      expect(view.lastFrame()).toContain("➜ [✽] formatting"),
    );
    expect(visibleContentLines(view.lastFrame()!)[0]).toBe(lowerTop);

    view.stdin.write("\u001b[A");
    await waitForAssertion(() =>
      expect(visibleContentLines(view.lastFrame()!)[0]).toContain("➜ Profile:"),
    );
  });

  it("reveals Profile when setup focus wraps from the last control", async () => {
    const view = render(
      <InitApp
        proposal={proposal}
        proposalForSelection={() => proposal}
        width={80}
        terminalSize={SHORT_TERMINAL}
        color={false}
        animations={false}
        onDecision={() => undefined}
      />,
    );
    await waitForAssertion(() =>
      expect(view.lastFrame()).toContain("↓ MORE BELOW"),
    );

    for (let index = 0; index < CHECK_IDS.length + 5; index += 1) {
      view.stdin.write("\u001b[B");
    }
    await waitForAssertion(() =>
      expect(view.lastFrame()).toContain("↑ MORE ABOVE"),
    );

    view.stdin.write("\u001b[B");
    await waitForAssertion(() =>
      expect(visibleContentLines(view.lastFrame()!)[0]).toContain("➜ Profile:"),
    );
  });

  it("scrolls Review by rows and pages while restoring each phase offset", async () => {
    const reviewProposal = scrollableReviewProposal();
    const view = render(
      <InitApp
        proposal={reviewProposal}
        proposalForSelection={() => reviewProposal}
        width={80}
        terminalSize={SHORT_TERMINAL}
        color={false}
        animations={false}
        onDecision={() => undefined}
      />,
    );
    await waitForAssertion(() =>
      expect(view.lastFrame()).toContain("↓ MORE BELOW"),
    );

    view.stdin.write("\u001b[6~");
    await waitForAssertion(() =>
      expect(view.lastFrame()).toContain("↑ MORE ABOVE"),
    );
    const setupScrolled = view.lastFrame()!;

    view.stdin.write("\r");
    await waitForAssertion(() => {
      expect(view.lastFrame()).toContain("REVIEW CHANGES");
      expect(view.lastFrame()).not.toContain("↑ MORE ABOVE");
    });
    const reviewTop = view.lastFrame()!;
    expect(reviewTop).toContain("▀▀▀▀█ █▀▀▀▀");

    view.stdin.write("\u001b[B");
    await waitForAssertion(() =>
      expect(view.lastFrame()).toContain("↑ MORE ABOVE"),
    );
    expectScrolledDownBy(reviewTop, view.lastFrame()!, 1);

    view.stdin.write("\u001b[A");
    await waitForAssertion(() => expect(view.lastFrame()).toBe(reviewTop));

    view.stdin.write("\u001b[6~");
    await waitForAssertion(() =>
      expect(view.lastFrame()).toContain("↑ MORE ABOVE"),
    );
    expectScrolledDownBy(reviewTop, view.lastFrame()!, 16);

    view.stdin.write("\u001b[5~");
    await waitForAssertion(() => expect(view.lastFrame()).toBe(reviewTop));

    view.stdin.write("\u001b[B");
    view.stdin.write("\u001b[B");
    view.stdin.write("\u001b[B");
    await settleInput();
    const reviewScrolled = view.lastFrame()!;
    expectScrolledDownBy(reviewTop, reviewScrolled, 3);

    view.stdin.write("\u001b");
    await waitForAssertion(() => expect(view.lastFrame()).toBe(setupScrolled));

    view.stdin.write("\r");
    await waitForAssertion(() => expect(view.lastFrame()).toBe(reviewScrolled));
  });

  it("replays setup focus reveal after the terminal resizes during Review", async () => {
    const elementFor = (rows: number) => (
      <InitApp
        proposal={proposal}
        proposalForSelection={() => proposal}
        width={80}
        terminalSize={{ columns: 109, rows }}
        color={false}
        animations={false}
        onDecision={() => undefined}
      />
    );
    const view = render(elementFor(DEFAULT_TEST_ROWS));

    for (let index = 0; index < CHECK_IDS.length + 5; index += 1) {
      view.stdin.write("\u001b[B");
    }
    await settleInput();
    view.stdin.write("\r");
    await waitForAssertion(() =>
      expect(view.lastFrame()).toContain("APPLY CHANGES"),
    );

    view.rerender(elementFor(20));
    await waitForAssertion(() => {
      expect(renderedLines(view.lastFrame()!)).toHaveLength(20);
      expect(view.lastFrame()).toContain("↓ MORE BELOW");
    });
    view.stdin.write("b");

    await waitForAssertion(() => {
      expect(view.lastFrame()).toContain("Enable usage tracking");
      expect(view.lastFrame()).toContain("REVIEW CHANGES");
      expect(view.lastFrame()).not.toContain("APPLY CHANGES");
      expect(view.lastFrame()).toContain("↑ MORE ABOVE");
      expect(view.lastFrame()).toContain("↓ MORE BELOW");
    });
  });

  it("restores a setup offset beyond the shorter Review scroll range", async () => {
    const view = render(
      <InitApp
        proposal={proposal}
        proposalForSelection={() => proposal}
        width={80}
        terminalSize={SHORT_TERMINAL}
        color={false}
        animations={false}
        onDecision={() => undefined}
      />,
    );
    await waitForAssertion(() =>
      expect(view.lastFrame()).toContain("↓ MORE BELOW"),
    );

    for (let index = 0; index < 4; index += 1) {
      view.stdin.write("\u001b[6~");
    }
    await waitForAssertion(() => {
      expect(view.lastFrame()).toContain("↑ MORE ABOVE");
      expect(view.lastFrame()).not.toContain("↓ MORE BELOW");
    });
    const setupBottom = view.lastFrame()!;

    view.stdin.write("\r");
    await waitForAssertion(() =>
      expect(view.lastFrame()).toContain("REVIEW CHANGES"),
    );
    await settleInput();
    view.stdin.write("b");

    await waitForAssertion(() => expect(view.lastFrame()).toBe(setupBottom));
  });

  it("restores a Review offset beyond the shorter setup scroll range", async () => {
    const reviewProposal = tallReviewProposal();
    const view = render(
      <InitApp
        proposal={reviewProposal}
        proposalForSelection={() => reviewProposal}
        width={80}
        terminalSize={SHORT_TERMINAL}
        color={false}
        animations={false}
        onDecision={() => undefined}
      />,
    );

    view.stdin.write("\r");
    await waitForAssertion(() =>
      expect(view.lastFrame()).toContain("REVIEW CHANGES"),
    );
    for (let index = 0; index < 8; index += 1) {
      view.stdin.write("\u001b[6~");
    }
    await waitForAssertion(() => {
      expect(view.lastFrame()).toContain("↑ MORE ABOVE");
      expect(view.lastFrame()).not.toContain("↓ MORE BELOW");
    });
    const reviewBottom = view.lastFrame()!;

    view.stdin.write("b");
    await waitForAssertion(() => expect(view.lastFrame()).toContain("SETUP"));
    view.stdin.write("\r");

    await waitForAssertion(() => expect(view.lastFrame()).toBe(reviewBottom));
  });

  it.each([
    ["Space", " "],
    ["Enter", "\r"],
    ["Y", "y"],
  ])("applies with %s from a scrolled Review", async (_label, input) => {
    const reviewProposal = scrollableReviewProposal();
    const onDecision = vi.fn();
    const view = render(
      <InitApp
        proposal={reviewProposal}
        proposalForSelection={() => reviewProposal}
        width={80}
        terminalSize={SHORT_TERMINAL}
        color={false}
        animations={false}
        onDecision={onDecision}
      />,
    );

    view.stdin.write("\r");
    await waitForAssertion(() =>
      expect(view.lastFrame()).toContain("REVIEW CHANGES"),
    );
    view.stdin.write("\u001b[6~");
    await waitForAssertion(() =>
      expect(view.lastFrame()).toContain("↑ MORE ABOVE"),
    );
    view.stdin.write(input);
    await waitForAssertion(() =>
      expect(onDecision).toHaveBeenCalledWith(
        expect.objectContaining(reviewProposal),
      ),
    );
  });

  it("keeps Review back and cancellation keys available while scrolled", async () => {
    const reviewProposal = scrollableReviewProposal();
    const onDecision = vi.fn();
    const view = render(
      <InitApp
        proposal={reviewProposal}
        proposalForSelection={() => reviewProposal}
        width={80}
        terminalSize={SHORT_TERMINAL}
        color={false}
        animations={false}
        onDecision={onDecision}
      />,
    );

    view.stdin.write("\r");
    await waitForAssertion(() =>
      expect(view.lastFrame()).toContain("REVIEW CHANGES"),
    );
    view.stdin.write("\u001b[6~");
    await waitForAssertion(() =>
      expect(view.lastFrame()).toContain("↑ MORE ABOVE"),
    );
    const scrolledReview = view.lastFrame();
    view.stdin.write("\u001b");
    await waitForAssertion(() => expect(view.lastFrame()).toContain("SETUP"));
    expect(onDecision).not.toHaveBeenCalled();

    view.stdin.write("\r");
    await waitForAssertion(() => {
      expect(view.lastFrame()).toContain("↑ MORE ABOVE");
      expect(view.lastFrame()).toBe(scrolledReview);
    });
    view.stdin.write("n");
    await waitForAssertion(() =>
      expect(onDecision).toHaveBeenCalledWith(false),
    );
  });

  it("keeps setup Escape cancellation available after manual scrolling", async () => {
    const onDecision = vi.fn();
    const view = render(
      <InitApp
        proposal={proposal}
        proposalForSelection={() => proposal}
        width={80}
        terminalSize={SHORT_TERMINAL}
        color={false}
        animations={false}
        onDecision={onDecision}
      />,
    );

    await waitForAssertion(() =>
      expect(view.lastFrame()).toContain("↓ MORE BELOW"),
    );
    view.stdin.write("\u001b[6~");
    await waitForAssertion(() =>
      expect(view.lastFrame()).toContain("↑ MORE ABOVE"),
    );
    view.stdin.write("\u001b");
    await waitForAssertion(() =>
      expect(onDecision).toHaveBeenCalledWith(false),
    );
  });

  it("scrolls three rows per wheel report and ignores clicks", async () => {
    const reviewProposal = scrollableReviewProposal();
    const view = render(
      <InitApp
        proposal={reviewProposal}
        proposalForSelection={() => reviewProposal}
        width={80}
        terminalSize={SHORT_TERMINAL}
        color={false}
        animations={false}
        onDecision={() => undefined}
      />,
    );
    view.stdin.write("\r");
    await waitForAssertion(() =>
      expect(view.lastFrame()).toContain("REVIEW CHANGES"),
    );
    const reviewTop = view.lastFrame()!;

    view.stdin.write("\u001b[<65;20;8M");
    await waitForAssertion(() =>
      expect(view.lastFrame()).toContain("↑ MORE ABOVE"),
    );
    const wheelDown = view.lastFrame()!;
    expectScrolledDownBy(reviewTop, wheelDown, 3);

    view.stdin.write("\u001b[<0;20;8M");
    await settleInput();
    expect(view.lastFrame()).toBe(wheelDown);

    view.stdin.write("\u001b[<64;20;8M");
    await waitForAssertion(() => expect(view.lastFrame()).toBe(reviewTop));
  });

  it("clamps on a taller resize and uses the resized live width", async () => {
    const elementFor = (columns: number, rows: number) => (
      <InitApp
        proposal={proposal}
        proposalForSelection={() => proposal}
        width={80}
        terminalSize={{ columns, rows }}
        color={false}
        animations={false}
        onDecision={() => undefined}
      />
    );
    const view = render(elementFor(109, 20));
    await waitForAssertion(() =>
      expect(view.lastFrame()).toContain("↓ MORE BELOW"),
    );

    for (let index = 0; index < CHECK_IDS.length + 5; index += 1) {
      view.stdin.write("\u001b[B");
    }
    await waitForAssertion(() =>
      expect(view.lastFrame()).toContain("↑ MORE ABOVE"),
    );
    for (let index = 0; index < 4; index += 1) {
      view.stdin.write("\u001b[6~");
    }
    await waitForAssertion(() => {
      expect(view.lastFrame()).toContain("↑ MORE ABOVE");
      expect(view.lastFrame()).not.toContain("↓ MORE BELOW");
    });

    view.rerender(elementFor(109, 35));
    await waitForAssertion(() =>
      expect(renderedLines(view.lastFrame()!)).toHaveLength(35),
    );
    const resizedAtBottom = view.lastFrame()!;
    expect(resizedAtBottom).toContain("↑ MORE ABOVE");
    expect(resizedAtBottom).not.toContain("↓ MORE BELOW");

    const reference = render(elementFor(109, 35));
    await waitForAssertion(() =>
      expect(reference.lastFrame()).toContain("↓ MORE BELOW"),
    );
    for (let index = 0; index < CHECK_IDS.length + 5; index += 1) {
      reference.stdin.write("\u001b[B");
    }
    await waitForAssertion(() =>
      expect(reference.lastFrame()).toContain("↑ MORE ABOVE"),
    );
    reference.stdin.write("\u001b[6~");
    await waitForAssertion(() => {
      expect(reference.lastFrame()).toContain("↑ MORE ABOVE");
      expect(reference.lastFrame()).not.toContain("↓ MORE BELOW");
    });
    expect(resizedAtBottom).toBe(reference.lastFrame());

    view.rerender(elementFor(80, DEFAULT_TEST_ROWS));
    await waitForAssertion(() =>
      expect(renderedLines(view.lastFrame()!)).toHaveLength(DEFAULT_TEST_ROWS),
    );
    const narrowFrame = view.lastFrame()!;
    expect(narrowFrame).toContain("▀▀▀▀█ █▀▀▀▀");
    expect(
      Math.max(...renderedLines(narrowFrame).map((line) => [...line].length)),
    ).toBeLessThanOrEqual(80);
  });

  it("aligns the profile description with the Profile label", () => {
    const lines = setupFrame(proposal).split("\n");
    const profileLine = lines.find((line) => line.includes("Profile:"))!;
    const descriptionLine = lines.find((line) =>
      line.includes("Balanced local checks"),
    )!;

    expect(descriptionLine.indexOf("Balanced")).toBe(
      profileLine.indexOf("Profile:"),
    );
  });

  it.each([40, 80])(
    "reserves the wrapped disclosure area at %i columns",
    (width) => {
      const withDisclosure: InitProposal = {
        ...proposal,
        networkChecks: [
          {
            id: "vulnerabilities",
            usesNetwork: true,
            onUnavailable: "block",
            disclosure:
              "Online vulnerability checks send package names, exact versions, and ecosystem identifiers to api.osv.dev; source code and file hashes are not sent.",
          },
        ],
      };
      const emptyLines = setupFrame(proposal, width).split("\n");
      const disclosureLines = setupFrame(withDisclosure, width).split("\n");
      const emptyOutage = emptyLines.findIndex((line) =>
        line.includes("Block the commit"),
      );
      const disclosureOutage = disclosureLines.findIndex((line) =>
        line.includes("Block the commit"),
      );
      const disclosureStart = disclosureLines.findIndex((line) =>
        line.includes("NETWORK DISCLOSURE:"),
      );

      expect(disclosureStart).toBeGreaterThan(0);
      expect(emptyOutage).toBeGreaterThan(0);
      expect(emptyOutage).toBe(disclosureOutage);
      expect(emptyLines[disclosureStart]).not.toContain("NETWORK DISCLOSURE:");
    },
  );

  it("moves between outage options before selecting either one", async () => {
    const view = render(
      <InitApp
        proposal={proposal}
        proposalForSelection={({
          profile,
          checks,
          osvUnavailable = "block",
        }) => ({
          ...proposal,
          profile,
          recommendedChecks: checks ?? proposal.recommendedChecks,
          osvUnavailable,
        })}
        width={80}
        terminalSize={{ columns: 80, rows: DEFAULT_TEST_ROWS }}
        color={false}
        animations={false}
        onDecision={() => undefined}
      />,
    );

    for (let index = 0; index < CHECK_IDS.length + 1; index += 1) {
      view.stdin.write("\u001b[B");
    }
    await new Promise((resolve) => setImmediate(resolve));
    expect(view.lastFrame()).toContain("➜ [✽] Block the commit (recommended)");

    view.stdin.write("\u001b[B");
    await new Promise((resolve) => setImmediate(resolve));
    expect(view.lastFrame()).toContain("➜ [ ] Warn and allow the commit");

    view.stdin.write(" ");
    await new Promise((resolve) => setImmediate(resolve));
    expect(view.lastFrame()).toContain("➜ [✽] Warn and allow the commit");
    expect(view.lastFrame()).toContain("[ ] Block the commit (recommended)");

    view.stdin.write("\u001b[A");
    await new Promise((resolve) => setImmediate(resolve));
    expect(view.lastFrame()).toContain("➜ [ ] Block the commit (recommended)");

    view.stdin.write(" ");
    await new Promise((resolve) => setImmediate(resolve));
    expect(view.lastFrame()).toContain("➜ [✽] Block the commit (recommended)");
    expect(view.lastFrame()).toContain("[ ] Warn and allow the commit");
  });

  it("opens and applies review through the focused action buttons", async () => {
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

    for (let index = 0; index < CHECK_IDS.length + 5; index += 1) {
      view.stdin.write("\u001b[B");
    }
    await new Promise((resolve) => setImmediate(resolve));
    view.stdin.write(" ");
    await new Promise((resolve) => setImmediate(resolve));

    expect(view.lastFrame()).toContain("REVIEW CHANGES");
    expect(view.lastFrame()).toContain("APPLY CHANGES");

    view.stdin.write(" ");
    await new Promise((resolve) => setImmediate(resolve));
    expect(onDecision).toHaveBeenCalledWith(expect.objectContaining(proposal));
  });

  it("reviews concise file explanations without rendering raw diffs", async () => {
    const reviewProposal: InitProposal = {
      ...proposal,
      files: [
        fileChange(".zedbeerc.jsonc", null),
        fileChange(".git/hooks/pre-commit", "existing hook"),
        fileChange(".husky/pre-commit", null),
        fileChange(".git/hooks/pre-merge-commit", "existing merge hook"),
        fileChange(".husky/pre-merge-commit", null),
        fileChange("lefthook.yml", "existing config"),
        fileChange("package.json", "existing manifest"),
        fileChange("custom.txt", null),
      ],
    };
    const view = render(
      <InitApp
        proposal={reviewProposal}
        proposalForSelection={() => reviewProposal}
        width={80}
        terminalSize={{ columns: 80, rows: DEFAULT_TEST_ROWS }}
        color={false}
        animations={false}
        onDecision={() => undefined}
      />,
    );

    view.stdin.write("\r");
    await new Promise((resolve) => setImmediate(resolve));
    const frame = view.lastFrame()!;

    expect(frame).toContain("Review these changes before Zedbee saves them");
    expect(frame).toContain("Create Zedbee's repository configuration");
    expect(frame).toContain("Update the Git pre-commit hook");
    expect(frame).toContain("Create the tracked pre-commit hook");
    expect(frame).toContain("Update the Git pre-merge-commit hook");
    expect(frame).toContain("Create the tracked pre-merge-commit hook");
    expect(frame).toContain("Update the Lefthook configuration");
    expect(frame).toContain("Update package.json to configure hook setup");
    expect(frame).toContain(
      "Create this file as part of Zedbee initialization",
    );
    expect(frame).not.toContain("DO NOT SHOW DIFF");
  });

  it("navigates profiles, checks, and OSV with one keyboard flow", async () => {
    const onDecision = vi.fn();
    const proposalForSelection = vi.fn(
      ({ profile, checks, osvUnavailable = "block" }: InitSelection) => ({
        ...proposal,
        profile,
        recommendedChecks:
          checks ??
          (profile === "fast"
            ? (["formatting", "lint"] as const)
            : profile === "recommended"
              ? (["formatting", "lint", "types"] as const)
              : ([
                  "formatting",
                  "lint",
                  "types",
                  "cyclomaticComplexity",
                  "readabilityComplexity",
                  "structuralSecurity",
                  "secrets",
                  "duplication",
                  "dependencyArchitecture",
                  "deadCode",
                  "reactCorrectness",
                  "reactAccessibility",
                  "vulnerabilities",
                ] as const)),
        osvUnavailable,
        networkChecks:
          profile === "thorough" || checks?.includes("vulnerabilities")
            ? [
                {
                  id: "vulnerabilities" as const,
                  usesNetwork: true,
                  onUnavailable: osvUnavailable,
                  disclosure:
                    "Online vulnerability checks send package names, exact versions, and ecosystem identifiers to api.osv.dev; source code and file hashes are not sent.",
                },
              ]
            : [],
        files: [
          {
            relativePath: ".zedbeerc.jsonc",
            before: null,
            after: `${profile}:${checks?.join(",") ?? "profile"}`,
            beforeHash: null,
            afterHash: "hash",
            diff: `exact:${profile}:${checks?.join(",") ?? "profile"}`,
            mode: 0o644,
          },
        ],
      }),
    );
    const view = render(
      <InitApp
        proposal={proposal}
        proposalForSelection={proposalForSelection}
        width={80}
        terminalSize={{ columns: 80, rows: DEFAULT_TEST_ROWS }}
        color={false}
        animations={false}
        onDecision={onDecision}
      />,
    );

    const initialFrame = lastVisibleFrame(view);
    expect(initialFrame).toContain("▀▀▀▀█ █▀▀▀▀");
    expect(initialFrame).toContain("SETUP");
    expect(initialFrame).toContain(
      "Install pre-commit and pre-merge-commit hooks: Yes",
    );
    expect(initialFrame).toContain("Method: Git hooks");
    expect(initialFrame).toContain("CHECKS");
    expect(initialFrame).toContain("➜ Profile:");
    expect(initialFrame).toContain("[✽] formatting");
    expect(initialFrame).toContain("VULNERABILITY SERVICE OUTAGES");
    expect(initialFrame).toContain(
      "What should Zedbee do if OSV cannot be reached?",
    );
    expect(initialFrame).toContain("[✽] Block the commit (recommended)");
    expect(initialFrame).toContain("[ ] Warn and allow the commit");
    expect(initialFrame).toContain("Enter Review");
    expect(initialFrame).not.toContain("B/W Outage behavior");
    expect(initialFrame).not.toContain("exact:");

    view.stdin.write("\u001b[C");
    await new Promise((resolve) => setImmediate(resolve));
    expect(view.lastFrame()).toContain("Profile:  fast  recommended  thorough");
    expect(view.lastFrame()).toContain("[✽] vulnerabilities");
    const disclosureLine = view
      .lastFrame()!
      .split("\n")
      .findIndex((line) => line.includes("NETWORK DISCLOSURE:"));
    const vulnerabilityLine = view
      .lastFrame()!
      .split("\n")
      .findIndex((line) => line.includes("[✽] vulnerabilities"));
    expect(disclosureLine).toBeGreaterThan(vulnerabilityLine + 1);

    view.stdin.write("\u001b[B");
    await new Promise((resolve) => setImmediate(resolve));
    view.stdin.write(" ");
    await new Promise((resolve) => setImmediate(resolve));
    expect(view.lastFrame()).toContain("custom");
    expect(view.lastFrame()).toContain(
      "Custom checks based on the thorough profile.",
    );
    expect(view.lastFrame()).toContain("➜ [ ] formatting");
    for (let index = 0; index < 13; index += 1) {
      view.stdin.write("\u001b[B");
    }
    await new Promise((resolve) => setImmediate(resolve));
    expect(view.lastFrame()).toContain("➜ [✽] Block the commit (recommended)");
    view.stdin.write("\u001b[B");
    await new Promise((resolve) => setImmediate(resolve));
    expect(view.lastFrame()).toContain("➜ [ ] Warn and allow the commit");
    view.stdin.write(" ");
    await new Promise((resolve) => setImmediate(resolve));
    expect(view.lastFrame()).toContain("➜ [✽] Warn and allow the commit");
    expect(view.lastFrame()).toContain("[ ] Block the commit (recommended)");
    view.stdin.write("\r");
    await new Promise((resolve) => setImmediate(resolve));
    expect(view.lastFrame()).toContain("REVIEW CHANGES");
    expect(view.lastFrame()).toContain(
      "Create Zedbee's repository configuration",
    );
    expect(view.lastFrame()).not.toContain("exact:thorough:");
    expect(view.lastFrame()).toContain("Space/Enter/Y Apply");
    expect(view.lastFrame()).not.toContain("[✽] formatting");
    view.stdin.write("b");
    await new Promise((resolve) => setImmediate(resolve));
    expect(view.lastFrame()).toContain("SETUP");
    expect(view.lastFrame()).not.toContain("exact:");
    view.stdin.write("\r");
    await new Promise((resolve) => setImmediate(resolve));
    view.stdin.write("y");
    await new Promise((resolve) => setImmediate(resolve));

    const decision = onDecision.mock.calls[0]?.[0] as InitProposal;
    expect(decision.profile).toBe("thorough");
    expect(decision.recommendedChecks).toHaveLength(12);
    expect(decision.recommendedChecks).not.toContain("formatting");
    expect(decision.recommendedChecks).toContain("vulnerabilities");
    expect(decision.osvUnavailable).toBe("warn");
  });

  it("keeps the branded setup panel inside a narrow terminal", () => {
    const view = render(
      <InitApp
        proposal={proposal}
        proposalForSelection={() => proposal}
        width={40}
        terminalSize={{ columns: 40, rows: DEFAULT_TEST_ROWS }}
        color={false}
        animations={false}
        onDecision={() => undefined}
      />,
    );

    const frame = lastVisibleFrame(view);
    expect(frame).toContain("ZEDBEE");
    expect(frame).toContain("SETUP");
    expect(
      Math.max(...frame.split("\n").map((line) => [...line].length)),
    ).toBeLessThanOrEqual(40);
  });

  it("keeps the complete proportional brand visible at 109 columns", () => {
    const frame = setupFrame(proposal, 109);
    const lines = frame.split("\n");
    const panelTop = lines.findIndex((line) => line.includes("┌"));
    const wordmarkTop = lines.findIndex((line) => line.includes("▀▀▀▀█"));
    const wordmarkLeft = lines[wordmarkTop]!.indexOf("▀▀▀▀█");
    const wordmarkWidth = pixelWordmarkWidth(true);
    const beeLeft = wordmarkLeft + wordmarkWidth + 2;
    const beeWidth = pixelBeeWidth(true);
    const brandRows = lines
      .slice(0, panelTop)
      .map((line) => line.slice(wordmarkLeft, beeLeft + beeWidth))
      .filter((line) => !/^█+$/u.test(line));
    const occupiedBrandRows = brandRows.filter((line) => /[▀▄█]/u.test(line));
    const occupiedWordmarkRows = brandRows.filter((line) =>
      /[▀▄█]/u.test(line.slice(0, wordmarkWidth)),
    );
    const occupiedBeeRows = brandRows.filter((line) =>
      /[▀▄█]/u.test(line.slice(beeLeft - wordmarkLeft)),
    );

    expect(brandRows.some((line) => line.includes("▀"))).toBe(true);
    expect(panelTop).toBe(13);
    expect(occupiedBrandRows).toHaveLength(6);
    expect(occupiedWordmarkRows).toHaveLength(6);
    expect(occupiedBeeRows).toHaveLength(6);
  });

  it("uses a responsive refresh rate for keyboard interaction", () => {
    expect(initMaxFps()).toBeGreaterThan(1);
  });

  it("homes the temporary screen exactly once so setup starts at the top", () => {
    const write = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    const options = initRenderOptions();

    options.onRender?.();
    options.onRender?.();

    expect(options).toMatchObject({ alternateScreen: true });
    expect(write).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledWith("\u001b[H");
    write.mockRestore();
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
      const { runInitPrompt } = await import("../../src/ui/init-app.js");
      await expect(
        runInitPrompt(
          proposal,
          { width: 80, color: false, animations: false },
          () => proposal,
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

describe("formatting engine choice", () => {
  it("shows the four formatting choices and cycles them", async () => {
    const detected: InitProposal = {
      ...proposal,
      formattingDetection: [
        {
          projectRoot: ".",
          version: "3.9.6",
          status: "available",
          executableConfig: false,
          configPaths: [".prettierrc.json"],
        },
      ],
    };
    const view = render(
      <InitApp
        proposal={detected}
        proposalForSelection={() => detected}
        width={80}
        terminalSize={{ columns: 80, rows: DEFAULT_TEST_ROWS }}
        color={false}
        animations={false}
        onDecision={() => undefined}
      />,
    );

    await waitForAssertion(() =>
      expect(view.lastFrame()).toContain("Detected Prettier 3.9.6"),
    );
    expect(view.lastFrame()).toContain("Copy my settings");
    expect(view.lastFrame()).toContain("Use my project's Prettier");
    expect(view.lastFrame()).toContain("Use Zedbee defaults");
    expect(view.lastFrame()).toContain("Do not check formatting");

    for (let index = 0; index < CHECK_IDS.length + 3; index += 1) {
      view.stdin.write("\u001b[B");
    }
    await waitForAssertion(() =>
      expect(view.lastFrame()).toContain("➜ Formatting"),
    );
    view.stdin.write("\u001b[C");
    await waitForAssertion(() =>
      expect(view.lastFrame()).toContain("[✽] Do not check formatting"),
    );
  });

  it("offers only secondary choices when no setup was detected", async () => {
    const view = render(
      <InitApp
        proposal={{ ...proposal, formattingDetection: [] }}
        proposalForSelection={() => proposal}
        width={80}
        terminalSize={{ columns: 80, rows: DEFAULT_TEST_ROWS }}
        color={false}
        animations={false}
        onDecision={() => undefined}
      />,
    );

    await waitForAssertion(() =>
      expect(view.lastFrame()).toContain("No project Prettier setup detected"),
    );
    expect(view.lastFrame()).toContain("Use Zedbee defaults");
    expect(view.lastFrame()).toContain("Do not check formatting");
    expect(view.lastFrame()).not.toContain("Copy my settings");
    expect(view.lastFrame()).not.toContain("Use my project's Prettier");
  });

  it("shows every detected project before formatting trust is confirmed", async () => {
    const detected: InitProposal = {
      ...proposal,
      formattingDetection: [
        {
          projectRoot: ".",
          version: "3.9.6",
          status: "available",
          executableConfig: true,
          configPaths: ["prettier.config.mjs"],
        },
        {
          projectRoot: "packages/app",
          version: "3.0.3",
          status: "available",
          executableConfig: true,
          configPaths: ["packages/app/prettier.config.cjs"],
        },
      ],
    };
    const view = render(
      <InitApp
        proposal={detected}
        proposalForSelection={() => detected}
        width={100}
        terminalSize={{ columns: 100, rows: DEFAULT_TEST_ROWS }}
        color={false}
        animations={false}
        onDecision={() => undefined}
      />,
    );

    await waitForAssertion(() =>
      expect(view.lastFrame()).toContain(
        "Detected Prettier 3.9.6 in repository root",
      ),
    );
    expect(view.lastFrame()).toContain(
      "Detected Prettier 3.0.3 in packages/app",
    );
  });

  it("allows review with saved trust and lets the user withdraw confirmation", async () => {
    const trusted = { ...proposal, formatting: "project" as const };
    const view = render(
      <InitApp
        proposal={trusted}
        projectPrettierTrustStored={true}
        proposalForSelection={() => trusted}
        width={80}
        terminalSize={{ columns: 80, rows: DEFAULT_TEST_ROWS }}
        color={false}
        animations={false}
        onDecision={() => undefined}
      />,
    );
    await settleInput();
    view.stdin.write("\r");
    await waitForAssertion(() =>
      expect(view.lastFrame()).toContain("APPLY CHANGES"),
    );
    view.stdin.write("b");
    await waitForAssertion(() =>
      expect(view.lastFrame()).not.toContain("APPLY CHANGES"),
    );
    view.stdin.write("t");
    await settleInput();
    view.stdin.write("\r");
    await settleInput();
    expect(view.lastFrame()).not.toContain("APPLY CHANGES");
  });

  it("requires separate executable-code trust confirmation before review", async () => {
    const detected: InitProposal = {
      ...proposal,
      formattingDetection: [
        {
          projectRoot: ".",
          version: "3.9.6",
          status: "available",
          executableConfig: false,
          configPaths: [".prettierrc.json"],
        },
      ],
    };
    const selected = (
      formatting: InitFormattingChoice | undefined,
      projectTrust: boolean,
    ): InitProposal => ({
      ...detected,
      ...(formatting === undefined ? {} : { formatting }),
      projectPrettierTrustConfirmed: projectTrust,
    });
    const view = render(
      <InitApp
        proposal={detected}
        proposalForSelection={({ formatting, projectTrust }) =>
          selected(formatting, projectTrust === true)
        }
        width={80}
        terminalSize={{ columns: 80, rows: DEFAULT_TEST_ROWS }}
        color={false}
        animations={false}
        onDecision={() => undefined}
      />,
    );

    for (let index = 0; index < CHECK_IDS.length + 3; index += 1) {
      view.stdin.write("\u001b[B");
    }
    await waitForAssertion(() =>
      expect(view.lastFrame()).toContain("➜ Formatting"),
    );
    view.stdin.write("\u001b[D");
    await waitForAssertion(() =>
      expect(view.lastFrame()).toContain("[✽] Use my project's Prettier"),
    );
    expect(view.lastFrame()).toContain("executable code");
    expect(view.lastFrame()).toContain(
      "Press T to confirm executable-code trust before review.",
    );

    view.stdin.write("\r");
    await settleInput();
    expect(view.lastFrame()).not.toContain("APPLY CHANGES");

    view.stdin.write("t");
    await waitForAssertion(() =>
      expect(view.lastFrame()).toContain("[✓] Executable-code trust confirmed"),
    );

    view.stdin.write("\r");
    await waitForAssertion(() => {
      expect(view.lastFrame()).toContain("REVIEW CHANGES");
      expect(view.lastFrame()).toContain("APPLY CHANGES");
    });
  });
});

describe("formatting scope and prepared review", () => {
  it("shows project scope and lets the user choose repository formatting", async () => {
    const detected: InitProposal = {
      ...proposal,
      formattingScope: "projects",
      formattingScopeRoots: ["web"],
      formattingDetection: [
        {
          projectRoot: "web",
          version: "3.8.1",
          status: "available",
          executableConfig: false,
          configPaths: ["web/.prettierrc"],
        },
      ],
    };
    const select = vi.fn((..._args: unknown[]) => detected);
    const view = render(
      <InitApp
        proposal={detected}
        proposalForSelection={select}
        width={100}
        terminalSize={{ columns: 100, rows: DEFAULT_TEST_ROWS }}
        color={false}
        animations={false}
        onDecision={() => undefined}
      />,
    );
    await waitForAssertion(() =>
      expect(view.lastFrame()).toContain("Formatting"),
    );
    expect(view.lastFrame()).toContain("Detected project folders: web");
    for (
      let i = 0;
      i < CHECK_IDS.length + 8 &&
      !view.lastFrame()?.includes("➜ Formatting scope");
      i++
    ) {
      view.stdin.write("\u001b[B");
      await new Promise((resolve) => setTimeout(resolve, 15));
    }
    expect(view.lastFrame()).toContain("➜ Formatting scope");
    view.stdin.write("\u001b[C");
    await waitForAssertion(() =>
      expect((select.mock.calls.at(-1)?.[0] as InitSelection).scope).toBe(
        "repository",
      ),
    );
    view.unmount();
  });
  it("prepares exact formatted content before review and applies those reviewed bytes", async () => {
    const prepared: InitProposal = { ...proposal, files: [] };
    const prepareReview = vi.fn(async () => prepared);
    const decision = vi.fn();
    const view = render(
      <InitApp
        proposal={proposal}
        proposalForSelection={() => proposal}
        prepareReview={prepareReview}
        width={100}
        terminalSize={{ columns: 100, rows: DEFAULT_TEST_ROWS }}
        color={false}
        animations={false}
        onDecision={decision}
      />,
    );
    await waitForAssertion(() => expect(view.lastFrame()).toContain("SETUP"));
    view.stdin.write("\r");
    await waitForAssertion(() =>
      expect(view.lastFrame()).toContain("APPLY CHANGES"),
    );
    view.stdin.write("\r");
    await waitForAssertion(() =>
      expect(decision).toHaveBeenCalledWith(prepared),
    );
    expect(prepareReview).toHaveBeenCalledOnce();
    view.unmount();
  });
});

describe("executable settings evaluation ownership", () => {
  const copyProposal: InitProposal = {
    ...proposal,
    formatting: "copy",
    projectPrettierTrustConfirmed: true,
    formattingDetection: [
      {
        projectRoot: ".",
        status: "available",
        executableConfig: true,
        configPaths: ["prettier.config.js"],
      },
    ],
  };

  it("starts only one evaluation for rapid repeated E input", async () => {
    let resolve!: (value: undefined) => void;
    const evaluate = vi.fn(
      () =>
        new Promise<undefined>((done) => {
          resolve = done;
        }),
    );
    const view = render(
      <InitApp
        proposal={copyProposal}
        proposalForSelection={() => copyProposal}
        evaluateExecutableImport={evaluate}
        width={100}
        terminalSize={{ columns: 100, rows: 120 }}
        color={false}
        animations={false}
        onDecision={() => undefined}
      />,
    );
    view.stdin.write("e");
    view.stdin.write("e");
    await settleInput();
    expect(evaluate).toHaveBeenCalledTimes(1);
    expect(view.lastFrame()).toContain("Evaluating executable settings...");
    resolve(undefined);
    await settleInput();
    view.unmount();
  });

  it("renders evaluation failure and permits retry", async () => {
    let attempts = 0;
    const evaluate = async () => {
      if (++attempts === 1) throw new Error("Formatter configuration failed");
      return undefined;
    };
    const view = render(
      <InitApp
        proposal={copyProposal}
        proposalForSelection={() => copyProposal}
        evaluateExecutableImport={evaluate}
        width={100}
        terminalSize={{ columns: 100, rows: 120 }}
        color={false}
        animations={false}
        onDecision={() => undefined}
      />,
    );
    view.stdin.write("e");
    await waitForAssertion(() =>
      expect(view.lastFrame()).toContain("Formatter configuration failed"),
    );
    view.stdin.write("e");
    await settleInput();
    expect(attempts).toBe(2);
    await waitForAssertion(() =>
      expect(view.lastFrame()).not.toContain("Formatter configuration failed"),
    );
    view.unmount();
  });

  it.each(["n", "\u001b[C", "\r"])(
    "aborts evaluation on exit/navigation %j and ignores its late result",
    async (input) => {
      let signal: AbortSignal | undefined;
      let resolve!: (
        value: NonNullable<InitSelection["evaluatedImport"]>,
      ) => void;
      const evaluate = (value: AbortSignal) => {
        signal = value;
        return new Promise<NonNullable<InitSelection["evaluatedImport"]>>(
          (done) => {
            resolve = done;
          },
        );
      };
      const acceptedImports: InitSelection["evaluatedImport"][] = [];
      const decision = vi.fn();
      const view = render(
        <InitApp
          proposal={copyProposal}
          proposalForSelection={(selection) => {
            acceptedImports.push(selection.evaluatedImport);
            return copyProposal;
          }}
          evaluateExecutableImport={evaluate}
          width={100}
          terminalSize={{ columns: 100, rows: 120 }}
          color={false}
          animations={false}
          onDecision={decision}
        />,
      );
      view.stdin.write("e");
      await settleInput();
      expect(signal?.aborted).toBe(false);
      view.stdin.write(input);
      await settleInput();
      expect(signal?.aborted).toBe(true);
      resolve({
        imported: { settings: { semi: false }, overrides: [], limitations: [] },
        evaluatedConfigs: [{ path: "prettier.config.js", sha256: "stale" }],
      });
      await settleInput();
      expect(acceptedImports.every((value) => value === undefined)).toBe(true);
      if (input === "n")
        expect(decision).toHaveBeenCalledExactlyOnceWith(false);
      view.unmount();
    },
  );
});
