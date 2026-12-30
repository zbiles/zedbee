import type { CheckId } from "../../../core/catalog/check-ids.js";
import type { ExecutionClass } from "../../../core/checks/contract/adapter.js";

export interface CheckApplicabilityDescription {
  readonly applicable: boolean;
  readonly incomplete?: boolean;
  readonly uncoveredPaths?: readonly string[];
  readonly unownedPaths?: readonly string[];
  readonly targets: readonly string[];
  readonly executionClass: ExecutionClass;
  readonly reason?: string;
}

export interface EffectiveSettingDescription {
  readonly value: unknown;
  readonly source: "profile" | "repository";
  readonly customized: boolean;
}

export interface CheckConfigurationDescription {
  readonly customized: boolean;
  readonly values: Readonly<Record<string, EffectiveSettingDescription>>;
  readonly overrides: readonly Readonly<{
    readonly files: readonly string[];
    readonly excludeFiles?: readonly string[];
    readonly values: Readonly<Record<string, unknown>>;
  }>[];
}

export interface CheckDescription {
  readonly id: CheckId;
  readonly description: string;
  readonly severity: string;
  readonly timing: string;
  readonly applicability: "applicable" | "not-applicable" | "incomplete";
  readonly uncoveredPaths?: readonly string[];
  readonly unownedPaths?: readonly string[];
  readonly targets: readonly string[];
  readonly executionClass: ExecutionClass;
  readonly network: "none" | "online-package-metadata-only";
  readonly engine: {
    readonly name: string;
    readonly version: string;
    readonly license: string;
  };
  readonly effectiveEngines?: readonly {
    readonly kind: "managed" | "project";
    readonly projectRoot: string;
    readonly name: string;
    readonly version: string;
    readonly license: string;
  }[];
  readonly limitation: string;
  readonly automaticFix?: string;
  readonly configuration: CheckConfigurationDescription;
  readonly reason?: string;
}
