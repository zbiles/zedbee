const LOCAL_STEPS = Object.freeze([
  { id: "build", command: "npm", args: ["run", "build"] },
  { id: "plugin", command: "npm", args: ["run", "plugin:check"] },
  { id: "typecheck", command: "npm", args: ["run", "typecheck"] },
  {
    id: "tests",
    command: "node",
    args: ["node_modules/vitest/vitest.mjs", "run"],
  },
  {
    id: "schema",
    command: "node",
    args: ["dist/core/configuration/json-schema.js", "--check"],
  },
  { id: "licenses", command: "npm", args: ["run", "licenses:check"] },
  {
    id: "benchmark",
    command: "node",
    args: ["--experimental-strip-types", "bench/run.mts", "--smoke"],
  },
  {
    id: "package",
    command: "node",
    args: ["scripts/check-package-contents.mjs"],
  },
  {
    id: "diff",
    command: "git",
    args: ["--no-pager", "diff", "--check"],
  },
]);

export function verificationSteps(mode = "verify") {
  if (mode !== "verify" && mode !== "release") {
    throw new TypeError("Unknown release verification mode.");
  }
  const steps =
    mode === "release"
      ? [
          {
            id: "dependency-audit",
            command: "node",
            args: ["scripts/audit-production-dependencies.mjs"],
          },
          ...LOCAL_STEPS,
        ]
      : LOCAL_STEPS;
  return steps.map((step) =>
    Object.freeze({ ...step, args: Object.freeze([...step.args]) }),
  );
}

export function packageManagerInstall(manager, tarball) {
  if (!["npm", "pnpm", "yarn", "bun"].includes(manager)) {
    throw new TypeError("Unsupported package manager.");
  }
  if (
    typeof tarball !== "string" ||
    tarball.length === 0 ||
    tarball.includes("\0")
  ) {
    throw new TypeError("Invalid package tarball path.");
  }
  return Object.freeze({
    command: manager,
    args: Object.freeze([
      manager === "npm" ? "install" : "add",
      "--ignore-scripts",
      tarball,
    ]),
  });
}
