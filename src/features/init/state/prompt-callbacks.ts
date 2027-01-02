import type { InitSelection } from "../domain/selection-policy.js";
import type {
  InitProposal,
  EvaluatedExecutableImports,
} from "../contract/types.js";

/** Work the setup screens ask for while the user makes choices. */

export interface InitPromptCallbacks {
  readonly proposalForSelection: (selection: InitSelection) => InitProposal;
  readonly evaluateExecutableImport?:
    | ((signal: AbortSignal) => Promise<EvaluatedExecutableImports | undefined>)
    | undefined;
  readonly prepareReview?: (proposal: InitProposal) => Promise<InitProposal>;
}
