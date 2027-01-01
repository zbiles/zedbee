import { SOURCE_GLOBS } from "../../../core/project/source-paths.js";
import {
  validateAccessibilitySettings,
  type AccessibilitySettings,
} from "../../../core/configuration/checks/accessibility.js";
import { createRequire } from "node:module";
import type { ESLint, Linter } from "eslint";
import { major } from "semver";
import { managedHooksPlugin } from "../../../core/configuration/react-hooks/managed-hooks-plugin.js";
import { managedAccessibilityPlugin } from "./managed-accessibility-plugin.js";

const require = createRequire(import.meta.url);

type ReactFlatConfigs = {
  readonly recommended: Linter.Config;
  readonly "jsx-runtime": Linter.Config;
};

type HooksFlatConfigs = {
  readonly recommended: Linter.Config;
};

/** Props that styling libraries, and Next.js itself, add to DOM elements. */
const LIBRARY_PROPS = ["css", "global", "jsx", "tw"];

/** How a project renders, when that is not React DOM alone. */
export interface ReactRenderer {
  /** Lowercase tags can name things other than DOM elements. */
  readonly ownElements?: boolean;
}

function calibratedRules(
  reactVersion: string,
  { ownElements = false }: ReactRenderer,
): Linter.RulesRecord {
  return {
    "react/no-unknown-property": ownElements
      ? "off"
      : ["error", { ignore: LIBRARY_PROPS }],
    // React 19 ignores propTypes, so declaring them would change nothing.
    ...(major(reactVersion) >= 19 ? { "react/prop-types": "off" } : {}),
  };
}

export function managedReactCorrectnessConfig(
  reactVersion: string,
  renderer: ReactRenderer = {},
): Linter.Config {
  const reactPlugin =
    require("eslint-plugin-react") as typeof import("eslint-plugin-react");
  const reactHooksPlugin =
    managedHooksPlugin() as typeof import("eslint-plugin-react-hooks");
  const reactConfigs = reactPlugin.configs.flat as unknown as ReactFlatConfigs;
  const hooksConfigs = reactHooksPlugin.configs.flat as HooksFlatConfigs;
  return {
    files: SOURCE_GLOBS,
    plugins: {
      react: reactPlugin,
      "react-hooks": reactHooksPlugin as unknown as ESLint.Plugin,
    },
    settings: { react: { version: reactVersion } },
    rules: {
      ...reactConfigs.recommended.rules,
      ...reactConfigs["jsx-runtime"].rules,
      ...hooksConfigs.recommended.rules,
      ...calibratedRules(reactVersion, renderer),
    },
  };
}

export function managedReactAccessibilityConfig(
  settings?: Readonly<AccessibilitySettings>,
): Linter.Config {
  const jsxA11yPlugin = managedAccessibilityPlugin() as ESLint.Plugin & {
    readonly flatConfigs: { readonly recommended: Linter.Config };
  };
  return {
    files: SOURCE_GLOBS,
    plugins: { "jsx-a11y": jsxA11yPlugin as ESLint.Plugin },
    rules: { ...jsxA11yPlugin.flatConfigs.recommended.rules },
    ...(settings === undefined
      ? {}
      : { settings: { "jsx-a11y": validateAccessibilitySettings(settings) } }),
  };
}
