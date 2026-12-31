import { render } from "ink-testing-library";
import { describe, expect, it, vi } from "vitest";
import type { InitProposal } from "../../../../src/features/init/contract/types.js";
import { InitApp } from "../../../../src/features/init/ui/app.js";
import { proposal, settleInput } from "./app-fixture.js";

describe("hook setup choices", () => {
  it("warns when a plain Git hook can exit before the scan", async () => {
    const notice = "pre-commit can exit on line 5, before the scan.";
    const warned: InitProposal = {
      ...proposal,
      hook: "raw",
      hookActivation: { status: "active", message: "", notices: [notice] },
    };
    const view = render(
      <InitApp
        proposal={warned}
        proposalForSelection={() => warned}
        width={130}
        terminalSize={{ columns: 130, rows: 120 }}
        color={false}
        animations={false}
        onDecision={vi.fn()}
      />,
    );
    await settleInput();
    expect(view.lastFrame()).toContain(notice);
    view.unmount();
  });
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
    const profile = lines.find((line) => line.includes("Profile:"))!;
    const detected = lines.find((line) => line.includes("Detected:"))!;
    expect(detected.indexOf("Detected:")).toBe(profile.indexOf("Profile:"));
    expect(view.lastFrame()).not.toContain("Files to stage");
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
          teammates:
            "Teammates activate hooks during normal dependency installation.",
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
    expect(frame).not.toContain("Files to stage");
    expect(frame).toContain("Tracked hooks and worktree support selected.");
    expect(frame).not.toContain(
      "The proposed tracked hooks activate in this checkout.",
    );
    expect(frame).not.toContain("git add --chmod=+x -f -- .husky/_/pre-commit");
    expect(frame).not.toContain("Commit the files Swarm adds or updates");
    expect(frame).not.toContain("Setup shows how to stage");
    view.stdin.write("\r");
    await settleInput();
    const review = view.lastFrame()!;
    expect(review).toContain("git add --chmod=+x -f -- .husky/_/pre-commit");
    expect(review).toContain(
      "git add -f -- .husky/_/h .husky/_/LICENSE.zedbee-husky",
    );
    expect(review).toContain("Commit the prepare script in package.json too.");
    expect(frame).not.toContain("Plain text staging instructions");
    view.unmount();
  });

  it("keeps independent repository and worktree choices and restores them after disabling hooks", async () => {
    const selectable: InitProposal = {
      ...proposal,
      hook: "husky",
      hookSelection: "tracked",
      hookChoices: ["none", "tracked", "repository", "raw"],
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
        width={130}
        terminalSize={{ columns: 130, rows: 120 }}
        color={false}
        animations={false}
        onDecision={vi.fn()}
      />,
    );
    await settleInput();
    expect(view.lastFrame()).toContain("Keep these hooks in version control?");
    expect(view.lastFrame()).toContain("Install support for worktrees?");
    view.stdin.write("\u001b[B");
    await settleInput();
    view.stdin.write("\u001b[B");
    await settleInput();
    view.stdin.write("\u001b[B");
    await settleInput();
    view.stdin.write(" ");
    await settleInput();
    expect(view.lastFrame()).toContain("[ ] Yes (Recommended)  [✽] No");
    view.stdin.write("\u001b[A");
    await settleInput();
    view.stdin.write(" ");
    await settleInput();
    expect(view.lastFrame()).toContain(".git/hooks");
    view.stdin.write("\u001b[B");
    await settleInput();
    expect(view.lastFrame()).toContain("➜ [✽] formatting");
    view.stdin.write("\u001b[A");
    await settleInput();
    view.stdin.write(" ");
    await settleInput();
    expect(view.lastFrame()).toContain(".husky/");
    expect(view.lastFrame()).toContain("[ ] Yes (Recommended)  [✽] No");
    view.stdin.write("\u001b[A");
    await settleInput();
    view.stdin.write(" ");
    await settleInput();
    expect(view.lastFrame()).toContain("Keep these hooks in version control?");
    view.stdin.write(" ");
    await settleInput();
    expect(view.lastFrame()).toContain("[ ] Yes (Recommended)  [✽] No");
    view.unmount();
  });

  it("retains the tracked choice when only tracked and local plans are safe", async () => {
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
        width={130}
        terminalSize={{ columns: 130, rows: 120 }}
        color={false}
        animations={false}
        onDecision={vi.fn()}
      />,
    );
    await settleInput();
    expect(view.lastFrame()).toContain("Keep these hooks in version control?");
    expect(view.lastFrame()).toContain("Install support for worktrees?");
    view.stdin.write("\u001b[B");
    await settleInput();
    view.stdin.write("\u001b[B");
    await settleInput();
    view.stdin.write(" ");
    await settleInput();
    expect(view.lastFrame()).toContain("[ ] Yes (Recommended)  [✽] No");
    view.stdin.write("\u001b[B");
    await settleInput();
    expect(view.lastFrame()).toContain("➜ [✽] formatting");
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
    expect(view.lastFrame()).not.toContain("Install support for worktrees?");
    expect(view.lastFrame()).toContain("existing hook integration");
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
