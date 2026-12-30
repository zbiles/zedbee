import { describe, expect, it } from "vitest";
import { childEnvironment } from "../../../src/shared/settings/child-environment.js";
import { UserDirectories } from "../../../src/shared/settings/directories.js";
import { Environment } from "../../../src/shared/settings/environment.js";
import { terminalColorEnabled } from "../../../src/shared/ui/text/style.js";

describe("Environment", () => {
  it.each(["", "0", "false", " No ", "OFF"])(
    "treats CI=%j as not running in CI everywhere",
    (CI) => {
      const environment = new Environment({ CI });
      expect(environment.inCi).toBe(false);
      expect(environment.ciProvider).toBeUndefined();
      expect(environment.updateChecksDisabled).toBe(false);
      expect(terminalColorEnabled(true, true, { CI })).toBe(true);
    },
  );

  it("treats any other CI value as running in CI everywhere", () => {
    const environment = new Environment({ CI: "1" });
    expect(environment.inCi).toBe(true);
    expect(environment.ciProvider).toBe("generic");
    expect(environment.updateChecksDisabled).toBe(true);
    expect(terminalColorEnabled(true, true, { CI: "1" })).toBe(false);
  });

  it("lists the merge parents Git provides to a hook", () => {
    const oid = "a".repeat(40);
    expect(
      new Environment({ [`GITHEAD_${oid}`]: "main", GIT_DIR: ".git" })
        .gitMergeHeads,
    ).toEqual([oid]);
  });
});

describe("UserDirectories", () => {
  const directories = (
    platform: NodeJS.Platform,
    variables: Record<string, string> = {},
  ) => new UserDirectories(new Environment(variables), platform, "/home/me");

  it("keeps every cache under one platform folder", () => {
    for (const [platform, root] of [
      ["darwin", "/home/me/Library/Caches/zedbee"],
      ["linux", "/home/me/.cache/zedbee"],
    ] as const) {
      const { observationCache, updateCache } = directories(platform);
      expect(observationCache).toBe(`${root}/observations`);
      expect(updateCache).toBe(`${root}/update.json`);
    }
  });

  it("honors absolute overrides and ignores relative ones", () => {
    expect(directories("darwin", { XDG_CACHE_HOME: "/c" }).cache).toBe(
      "/c/zedbee",
    );
    expect(directories("linux", { XDG_STATE_HOME: "/s" }).telemetry).toBe(
      "/s/zedbee/telemetry",
    );
    expect(directories("linux", { XDG_CACHE_HOME: "c" }).cache).toBe(
      "/home/me/.cache/zedbee",
    );
  });
});

describe("childEnvironment", () => {
  const caller = new Environment({
    PATH: "/bin",
    LANG: "fr_FR",
    NPM_TOKEN: "secret",
    SystemRoot: "C:\\Windows",
    WINDIR: "C:\\Windows",
  });

  it("never passes the caller's other variables", () => {
    expect(childEnvironment({ home: "/work" }, caller, "linux")).toEqual({
      PATH: "/bin",
      LANG: "C",
      LC_ALL: "C",
      HOME: "/work",
      TMPDIR: "/work",
    });
  });

  it("adds the caller's locale on request and Windows folders on Windows", () => {
    expect(
      childEnvironment({ home: "/w", inheritLocale: true }, caller, "win32"),
    ).toMatchObject({ LANG: "fr_FR", SystemRoot: "C:\\Windows" });
  });
});
