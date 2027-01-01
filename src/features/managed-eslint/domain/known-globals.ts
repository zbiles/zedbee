import globals from "globals";

/**
 * Browser names that read like ordinary variables. A bare `name` or `status`
 * is usually a missing declaration, so it is still reported.
 */
const LIKELY_MISTAKES = [
  "event",
  "external",
  "find",
  "length",
  "name",
  "parent",
  "status",
  "stop",
  "top",
];

/** Names of other runtimes and Vitest, which the `globals` package leaves out. */
const OTHER_NAMES = {
  Bun: false,
  Deno: false,
  assert: false,
  onTestFailed: false,
  onTestFinished: false,
  vi: false,
  vitest: false,
};

/**
 * Names that code can use without declaring them, and whether it may assign
 * them. A file does not say where it runs, so every common place counts.
 */
function knownGlobals(): Readonly<Record<string, boolean>> {
  const known: Record<string, boolean> = { ...OTHER_NAMES };
  for (const environment of [
    globals.browser,
    globals.worker,
    globals.serviceworker,
    globals.node,
    globals.commonjs,
    globals.jest,
    globals.mocha,
    globals.jasmine,
  ])
    for (const [name, writable] of Object.entries(environment))
      known[name] = known[name] === true || writable;
  for (const name of LIKELY_MISTAKES) delete known[name];
  return Object.freeze(known);
}

export const KNOWN_GLOBALS = knownGlobals();
