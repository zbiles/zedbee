import { readInstalledPackageVersion } from "../../../core/checks/contract/engine-identity.js";
import type { CheckDescription } from "../../../core/checks/contract/description.js";
import type { CheckId } from "../../../core/catalog/check-ids.js";

interface CatalogEntry {
  readonly description: string;
  readonly engine: Omit<CheckDescription["engine"], "version"> &
    ({ readonly packages: readonly string[] } | { readonly version: string });
  readonly limitation: string;
  readonly automaticFix?: string;
}

const eslint = {
  name: "ESLint",
  packages: ["eslint"],
  license: "MIT",
} as const;

export const CATALOG: Readonly<Record<CheckId, CatalogEntry>> = Object.freeze({
  formatting: {
    description: "Checks staged formatting.",
    engine: { name: "Prettier", packages: ["prettier"], license: "MIT" },
    limitation: "Reports formatting differences; scans do not modify files.",
    automaticFix: "zedbee fix formatting",
  },
  lint: {
    description: "Checks JavaScript and TypeScript correctness rules.",
    engine: eslint,
    limitation:
      "Uses Zedbee's managed rules and never loads project ESLint configuration.",
  },
  types: {
    description: "Checks TypeScript diagnostics in the staged workspace.",
    engine: {
      name: "TypeScript",
      packages: ["typescript"],
      license: "Apache-2.0",
    },
    limitation:
      "Requires a contained tsconfig.json and does not invent compiler settings.",
  },
  cyclomaticComplexity: {
    description: "Detects worsened cyclomatic complexity.",
    engine: eslint,
    limitation:
      "Measures syntax-level branch complexity, not runtime behavior.",
  },
  readabilityComplexity: {
    description: "Detects worsened readability complexity.",
    engine: {
      name: "ESLint + Zedbee rule",
      packages: ["eslint"],
      license: "MIT",
    },
    limitation:
      "This managed heuristic is intentionally not a Sonar Cognitive Complexity implementation.",
  },
  structuralSecurity: {
    description: "Finds high-confidence insecure JavaScript structures.",
    engine: { name: "ast-grep", packages: ["@ast-grep/napi"], license: "MIT" },
    limitation:
      "The built-in rules do not provide Semgrep-style taint, inter-file, or framework analysis.",
  },
  secrets: {
    description: "Finds secrets in the exact staged snapshot.",
    engine: {
      name: "Secretlint",
      packages: ["@secretlint/core"],
      license: "MIT",
    },
    limitation:
      "Scans changed regular UTF-8 files up to 1 MiB, not repository history; pattern matches can require human confirmation.",
  },
  duplication: {
    description: "Detects new and enlarged code clones.",
    engine: { name: "jscpd", packages: ["jscpd"], license: "MIT" },
    limitation:
      "Baseline comparison runs project analysis twice and small clones below managed thresholds are omitted.",
  },
  dependencyArchitecture: {
    description: "Detects new dependency graph violations.",
    engine: {
      name: "dependency-cruiser",
      packages: ["dependency-cruiser"],
      license: "MIT",
    },
    limitation:
      "Dynamic dependency construction can evade static graph resolution.",
  },
  deadCode: {
    description: "Detects newly unused code and dependency hygiene issues.",
    engine: { name: "Knip", packages: ["knip"], license: "ISC" },
    limitation:
      "Default Vite HTML modules and Next conventions are supported; custom Vite roots, inline/plugin entries, and dynamic conventions require explicit entryPoints.",
  },
  reactCorrectness: {
    description: "Checks React and Hooks correctness.",
    engine: {
      name: "ESLint React plugins",
      packages: ["eslint-plugin-react", "eslint-plugin-react-hooks"],
      license: "MIT",
    },
    limitation:
      "Calibrates from staged React dependency data and falls back to managed React 19.2 settings.",
  },
  reactAccessibility: {
    description: "Checks JSX accessibility for DOM React workspaces.",
    engine: {
      name: "eslint-plugin-jsx-a11y",
      packages: ["eslint-plugin-jsx-a11y"],
      license: "MIT",
    },
    limitation:
      "Static JSX rules cannot prove the accessibility of runtime interaction.",
  },
  vulnerabilities: {
    description: "Checks dependency lockfiles for known vulnerabilities.",
    engine: {
      name: "Zedbee OSV API client",
      version: "v1",
      license: "PolyForm-Small-Business-1.0.0",
    },
    limitation:
      "Online-only results depend on OSV availability, advisory freshness, and supported JavaScript lockfile data.",
  },
});

export function describeManagedEngine(
  checkId: CheckId,
  versions: Map<string, string>,
): CheckDescription["engine"] {
  const { engine } = CATALOG[checkId];
  if ("version" in engine) return Object.freeze({ ...engine });
  const version = engine.packages
    .map((name) => {
      const cached = versions.get(name);
      if (cached !== undefined) return cached;
      const installed = readInstalledPackageVersion(name) ?? "Unavailable";
      versions.set(name, installed);
      return installed;
    })
    .join(" / ");
  return Object.freeze({ name: engine.name, license: engine.license, version });
}
