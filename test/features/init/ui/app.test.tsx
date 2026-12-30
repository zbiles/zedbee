import type { InitSelection } from "../../../../src/features/init/domain/selection-policy.js";
import { stripVTControlCharacters } from "node:util";
import { render } from "ink-testing-library";
import { describe, expect, it, vi } from "vitest";
import { CHECK_IDS } from "../../../../src/core/catalog/check-ids.js";
import type { InitProposal } from "../../../../src/features/init/contract/types.js";
import { InitApp } from "../../../../src/features/init/ui/app.js";
import {
  alternateScreenMaxFps as initMaxFps,
  alternateScreenRenderOptions as initRenderOptions,
} from "../../../../src/shared/ui/alternate-screen-render.js";
import { pixelBeeWidth } from "../../../../src/shared/ui/pixels/bee.js";
import { pixelWordmarkWidth } from "../../../../src/shared/ui/pixels/wordmark.js";
import {
  proposal,
  DEFAULT_TEST_ROWS,
  fileChange,
} from "../state/app-fixture.js";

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

describe("InitApp", () => {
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
        fileChange(".husky/_/h", null),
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
    expect(frame).toContain("Create Husky's hook helpers.");
    expect(frame).not.toContain("Review the staging command");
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
      "Install pre-commit and pre-merge-commit hooks?",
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
