import { createFilePolicyResolver } from "../../src/configuration/file-policy.js";
import type { ResolvedConfig } from "../../src/configuration/resolved-config.js";
import type { ChangeSet } from "../../src/git/change-set.js";

const emptyChangeSet: ChangeSet = Object.freeze({
  files: new Map(),
  isEmpty: true,
  containsAddedLine: () => false,
});

export function testFilePolicyResolver(
  config: ResolvedConfig,
  changeSet: ChangeSet = emptyChangeSet,
) {
  return createFilePolicyResolver(config, changeSet);
}
