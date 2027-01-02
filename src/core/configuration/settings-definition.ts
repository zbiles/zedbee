import type { CheckId } from "../catalog/check-ids.js";

export type EslintRuleSeverity = "off" | "warn" | "error" | 0 | 1 | 2;

export type EslintRuleConfiguration =
  EslintRuleSeverity | readonly [EslintRuleSeverity, ...unknown[]];

export type SettingOrigin =
  | Readonly<{ kind: "profile"; profile: string }>
  | Readonly<{ kind: "repository"; configPath?: string }>
  | Readonly<{ kind: "override"; index: number; files: readonly string[] }>;

export type ResolvedConfigurationOrigins = Readonly<
  Record<CheckId, Readonly<Record<string, SettingOrigin>>>
>;
