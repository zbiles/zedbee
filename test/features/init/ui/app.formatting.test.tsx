import type { InitSelection } from "../../../../src/features/init/domain/selection-policy.js";
import { waitForAssertion } from "../../../helpers/wait-for-assertion.js";
import { render } from "ink-testing-library";
import { describe, expect, it, vi } from "vitest";
import { CHECK_IDS } from "../../../../src/core/catalog/check-ids.js";
import type {
  InitFormattingChoice,
  InitProposal,
} from "../../../../src/features/init/contract/types.js";
import { InitApp } from "../../../../src/features/init/ui/app.js";
import { proposal, DEFAULT_TEST_ROWS, settleInput } from "./app-fixture.js";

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
